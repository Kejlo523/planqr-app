import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { displayMessage, STUDENT_HINT_OUTCOMES, type DisplayMessage } from './displayMessages';
import { findStudentLessons } from './schedule';
import { attendanceDb, readCandidates } from './store';
import type { Lesson } from './timeline';
import { findLdapProfiles } from '../services/ldapProfileLookup';

/** How long a scan stays in the feed, so a display that polls every second sees each one. */
export const FEED_WINDOW_MS = 60_000;
const ONLINE_MS = 60_000;
const LAST_SEEN_WRITE_MS = 30_000;

export class DisplayConfigurationError extends Error {}

export const displayInput = z.object({
    name: z.string().trim().min(1).max(128),
    readerIds: z.array(z.string().trim().min(1).max(64)).min(1).max(20)
        .transform((ids) => [...new Set(ids)]),
});
export const displayId = z.coerce.number().int().positive();

export const hashDisplayToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
const newToken = () => {
    const token = randomBytes(32).toString('base64url');
    return { token, tokenHash: hashDisplayToken(token) };
};

const displayFields = {
    id: true, name: true, lastSeenAt: true, createdAt: true,
    readers: { select: { reader: { select: { id: true, label: true, groupId: true, direction: true } } } },
} as const;

type StoredDisplay = Awaited<ReturnType<typeof findDisplay>>;
const findDisplay = (id: number) => attendanceDb.readerDisplay.findUniqueOrThrow({ where: { id }, select: displayFields });

const displayView = (display: NonNullable<StoredDisplay>, now = Date.now()) => ({
    id: display.id,
    name: display.name,
    createdAt: display.createdAt.toISOString(),
    lastSeenAt: display.lastSeenAt?.toISOString() ?? null,
    online: Boolean(display.lastSeenAt && now - display.lastSeenAt.getTime() < ONLINE_MS),
    readers: display.readers.map(({ reader }) => reader).sort((a, b) => a.id.localeCompare(b.id)),
});

export async function listDisplays() {
    const displays = await attendanceDb.readerDisplay.findMany({ select: displayFields, orderBy: { name: 'asc' } });
    return displays.map((display) => displayView(display));
}

async function requireReaders(readerIds: string[]) {
    const found = await attendanceDb.attendanceReader.count({ where: { id: { in: readerIds } } });
    if (found !== readerIds.length) throw new DisplayConfigurationError('Wybierz czytniki z listy Kantecha.');
}

export async function createDisplay(input: z.infer<typeof displayInput>) {
    await requireReaders(input.readerIds);
    const { token, tokenHash } = newToken();
    const { id } = await attendanceDb.readerDisplay.create({
        data: { name: input.name, tokenHash, readers: { create: input.readerIds.map((readerId) => ({ readerId })) } },
        select: { id: true },
    });
    return { display: displayView(await findDisplay(id)), token };
}

export async function updateDisplay(id: number, input: z.infer<typeof displayInput>) {
    await requireReaders(input.readerIds);
    await attendanceDb.$transaction([
        attendanceDb.readerDisplayReader.deleteMany({ where: { displayId: id } }),
        attendanceDb.readerDisplay.update({
            where: { id },
            data: { name: input.name, readers: { create: input.readerIds.map((readerId) => ({ readerId })) } },
        }),
    ]);
    return displayView(await findDisplay(id));
}

export async function rotateDisplayToken(id: number) {
    const { token, tokenHash } = newToken();
    await attendanceDb.readerDisplay.update({ where: { id }, data: { tokenHash } });
    return { display: displayView(await findDisplay(id)), token };
}

export async function deleteDisplay(id: number) {
    await attendanceDb.readerDisplay.delete({ where: { id } });
}

/** Finds the display for a bearer token and records that it is online. */
export async function authenticateDisplay(token: string) {
    const display = await attendanceDb.readerDisplay.findUnique({
        where: { tokenHash: hashDisplayToken(token) },
        select: { id: true, name: true, lastSeenAt: true, readers: { select: { readerId: true } } },
    });
    if (!display) return null;
    const now = new Date();
    if (!display.lastSeenAt || now.getTime() - display.lastSeenAt.getTime() >= LAST_SEEN_WRITE_MS) {
        await attendanceDb.readerDisplay.update({ where: { id: display.id }, data: { lastSeenAt: now } });
    }
    return { id: display.id, name: display.name, readerIds: display.readers.map(({ readerId }) => readerId) };
}

export async function displayReaderIds(id: number) {
    const display = await attendanceDb.readerDisplay.findUnique({
        where: { id }, select: { readers: { select: { readerId: true } } },
    });
    return display?.readers.map(({ readerId }) => readerId) ?? null;
}

// Displays poll every second, so a failed plan lookup is not repeated for each poll.
const failedLookups = new Map<string, number>();
const FAILED_LOOKUP_MS = 60_000;

async function studentLessons(scan: { id: string; album: string | null; occurredAt: Date; attendanceOpenMinutes: number }, candidates: Lesson[]) {
    if (candidates.length) return candidates;
    if (!scan.album) return null;
    const now = Date.now();
    if ((failedLookups.get(scan.id) ?? 0) > now) return null;
    try {
        return await findStudentLessons(scan.album, scan.occurredAt, undefined, scan.attendanceOpenMinutes);
    } catch {
        for (const [id, until] of failedLookups) if (until <= now) failedLookups.delete(id);
        failedLookups.set(scan.id, now + FAILED_LOOKUP_MS);
        return null;
    }
}

/** Messages for the most recent scans on the given readers, newest first. */
export async function readDisplayFeed(readerIds: string[], now = new Date()): Promise<DisplayMessage[]> {
    if (!readerIds.length) return [];
    const scans = await attendanceDb.attendanceScan.findMany({
        where: { readerId: { in: readerIds }, receivedAt: { gte: new Date(now.getTime() - FEED_WINDOW_MS) } },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: 20,
    });
    if (!scans.length) return [];
    const profiles = await findLdapProfiles(scans.map(({ login }) => login));
    const messages = await Promise.all(scans.map(async (scan) => {
        const isLecturer = scan.isLecturer ?? Boolean(scan.scheduleId);
        const needsSession = ['recorded', 'opened', 'closed'].includes(scan.outcome);
        const at = scan.selectedAt && scan.selectedAt > scan.occurredAt ? scan.selectedAt : scan.occurredAt;
        const session = needsSession ? await attendanceDb.attendanceSession.findFirst({
            where: {
                roomKey: scan.roomKey, voided: false, openedAt: { lte: at },
                OR: [{ closesAt: null }, { closesAt: { gte: scan.occurredAt } }],
            },
            orderBy: { openedAt: 'desc' },
            select: { title: true },
        }) : null;
        const lessons = !isLecturer && STUDENT_HINT_OUTCOMES.has(scan.outcome)
            ? await studentLessons(scan, readCandidates(scan)) : undefined;
        return displayMessage(scan, {
            givenName: profiles.get(scan.login)?.givenName,
            sessionTitle: session?.title,
            lessons,
        });
    }));
    return messages.filter((message): message is DisplayMessage => message !== null);
}
