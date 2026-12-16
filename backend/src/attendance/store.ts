import { AttendanceScan, KantechEvent, Prisma, PrismaClient } from '@prisma/client';
import { env } from '../config/env';
import { findLecturerLessons, findLessons, findStudentLessons } from './schedule';
import { ATTENDANCE_RULES_VERSION, DEFAULT_ATTENDANCE_CUTOFF_MINUTES, DEFAULT_ATTENDANCE_OPEN_MINUTES, attendanceDeadline, buildTimeline, Lesson, lessonSchema, readerGroupScope } from './timeline';
import { MAX_ATTENDANCE_OPEN_MINUTES, readAttendanceCutoffMinutes, readAttendanceOpenMinutes } from './attendanceSettings';
import { shouldRemoveProjectedMember } from './attendanceMemberProjection';
import { cardAliasKeys, normalizeCardLogin } from './cardAlias';
import { attendanceIdentity } from './identity';

export const attendanceDb = new PrismaClient();
const transactionOptions = { timeout: 20_000 };

export async function lockRoom(tx: Prisma.TransactionClient, roomKey: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${roomKey}, 0))`;
}

export async function lockReaderConfiguration(tx: Prisma.TransactionClient) {
    await lockRoom(tx, 'planqr:reader-pairs');
}

export async function lockLecturerAttendance(tx: Prisma.TransactionClient, login: string) {
    await lockRoom(tx, JSON.stringify(['lecturer-attendance', login]));
}

export async function lessonsAvailableInRoom(
    tx: Prisma.TransactionClient, login: string, roomKey: string, lessons: Lesson[],
) {
    if (!lessons.length) return lessons;
    const assigned = await tx.attendanceSession.findMany({
        where: {
            ownerLogin: login, roomKey: { not: roomKey }, voided: false,
            OR: lessons.map(({ id, start }) => ({ lessonId: id, lessonStart: new Date(start) })),
        },
        select: { lessonId: true, lessonStart: true },
    });
    const assignedKeys = new Set(assigned.map(({ lessonId, lessonStart }) => JSON.stringify([lessonId, lessonStart.toISOString()])));
    return lessons.filter(({ id, start }) => !assignedKeys.has(JSON.stringify([id, start])));
}

export function readCandidates(scan: AttendanceScan): Lesson[] {
    return lessonSchema.array().parse(scan.candidates ?? []);
}

export async function projectRoom(tx: Prisma.TransactionClient, roomKey: string) {
    const scans = await tx.attendanceScan.findMany({
        where: { roomKey }, orderBy: [{ occurredAt: 'asc' }, { readerDirection: 'asc' }, { isLecturer: 'desc' }, { id: 'asc' }],
    });
    const existing = await tx.attendanceSession.findMany({
        where: { roomKey }, include: { members: true },
    });
    const byKey = new Map(existing.map((session) => [session.key, session]));
    const legacyManualCloses = new Map(existing.flatMap((session) =>
        session.manualClosedAt ? [[session.key, session.manualClosedAt] as const] : [],
    ));
    const sentSessions = new Map(existing.flatMap((session) =>
        session.sentAt ? [[session.key, session.sentAt] as const] : [],
    ));
    const { sessions, outcomes } = buildTimeline(
        scans.map((scan) => ({ ...scan, candidates: readCandidates(scan) })), legacyManualCloses, sentSessions,
    );
    // Keep an older saved attendance while a new schedule lookup is pending or cannot resolve it.
    const retainedLogins = new Set(scans.filter((scan) => scan.album && outcomes.get(scan.id) !== 'recorded')
        .map(({ login }) => login));
    for (const scan of scans) {
        const outcome = outcomes.get(scan.id)!;
        if (outcome !== scan.outcome) {
            await tx.attendanceScan.update({ where: { id: scan.id }, data: { outcome } });
        }
    }

    const voided = existing.filter(({ key, voided }) => !voided && !sessions.has(key)).map(({ id }) => id);
    if (voided.length) {
        await tx.attendanceSession.updateMany({ where: { id: { in: voided } }, data: { voided: true } });
    }

    for (const session of sessions.values()) {
        const { opener, lesson } = session;
        const previous = byKey.get(session.key);
        const data = {
            lessonId: lesson.id, title: lesson.title, lessonGroup: lesson.group ?? null,
            teacherScheduleId: lesson.teacherScheduleId ?? opener.scheduleId,
            lessonStart: new Date(lesson.start), lessonEnd: new Date(lesson.end),
            ownerLogin: opener.login, ownerName: lesson.teacherName || opener.name,
            roomKey, readerId: opener.readerId, roomLabel: lesson.room || opener.roomLabel,
            exitReaderId: opener.exitReaderId ?? null,
            openedAt: session.openedAt, closesAt: session.closesAt, voided: false,
        };
        const stored = previous && !previous.voided
            && previous.openedAt.getTime() === data.openedAt.getTime()
            && previous.closesAt?.getTime() === data.closesAt?.getTime()
            && previous.readerId === data.readerId
            && previous.exitReaderId === data.exitReaderId
            && previous.roomLabel === data.roomLabel
            && previous.lessonGroup === data.lessonGroup
            && previous.teacherScheduleId === data.teacherScheduleId
            && previous.ownerName === data.ownerName
            ? previous
            : previous
                ? await tx.attendanceSession.update({ where: { id: previous.id }, data })
                : await tx.attendanceSession.create({ data: { ...data, key: session.key } });

        const projectedLogins = new Set(session.members.keys());
        const removed = previous?.members
            .filter((member) => shouldRemoveProjectedMember(member.login, member.manual, member.removed,
                projectedLogins, retainedLogins))
            .map(({ id }) => id) ?? [];
        if (removed.length) await tx.attendanceMember.deleteMany({ where: { id: { in: removed } } });

        const members = new Map(previous?.members.map((member) => [member.login, member]));
        for (const value of session.members.values()) {
            const member = members.get(value.login);
            if (member?.manual || member?.removed) continue;
            if (!member) {
                await tx.attendanceMember.create({ data: { ...value, sessionId: stored.id } });
            } else if (member.count !== value.count || +member.firstAt !== +value.firstAt || +member.lastAt !== +value.lastAt) {
                await tx.attendanceMember.update({ where: { id: member.id }, data: value });
            }
        }
    }
}

async function ingestScans(tx: Prisma.TransactionClient, readerId: string, events: KantechEvent[]) {
    await lockReaderConfiguration(tx);
    const [reader, assignments, profiles] = await Promise.all([
        tx.attendanceReader.findUnique({ where: { id: readerId }, include: { entryReader: true, group: { select: { name: true } } } }),
        tx.attendanceCard.findMany({ where: { alias: { in: [...new Set(events.flatMap((event) => cardAliasKeys(event.alias)))] } } }),
        tx.ldapUser.findMany({ where: { username: { in: [...new Set(events.map((event) => normalizeCardLogin(event.alias)))] } } }),
    ]);
    const groupScope = reader?.groupId != null ? readerGroupScope(reader.groupId) : null;
    const entry = !groupScope && reader?.direction === 'EXIT' ? reader.entryReader : reader;
    const exitReaderId = entry?.singleReader ? entry.id : entry?.exitReaderId ?? null;
    const attendanceTimes = events.flatMap((event) =>
        event.captureMode === 'attendance' && event.occurredAt && event.granted ? [+event.occurredAt] : []);
    const attendanceCutoffMinutes = groupScope && attendanceTimes.length
        ? await readAttendanceCutoffMinutes(tx) : DEFAULT_ATTENDANCE_CUTOFF_MINUTES;
    const attendanceOpenMinutes = groupScope && attendanceTimes.length
        ? await readAttendanceOpenMinutes(tx) : DEFAULT_ATTENDANCE_OPEN_MINUTES;
    // Old lists can still receive taps in their original scope until they close.
    const legacySessions = !groupScope && entry?.direction && attendanceTimes.length
        ? await tx.attendanceSession.findMany({
            where: {
                readerId: entry.id, roomKey: { not: { startsWith: 'group:' } },
                voided: false, openedAt: { lte: new Date(Math.max(...attendanceTimes)) },
                OR: [{ closesAt: null }, { closesAt: { gt: new Date(Math.min(...attendanceTimes)) } }],
            },
            select: { roomKey: true, openedAt: true, closesAt: true }, orderBy: { openedAt: 'desc' },
        }) : [];
    const cards = new Map(assignments.map((card) => [card.alias, card]));
    const profilesByLogin = new Map(profiles.map((profile) => [profile.username, profile]));
    const results = new Map<string, string[]>();
    const data: (Prisma.AttendanceScanCreateManyInput & { occurredAt: Date })[] = [];
    const legacyCutover = env.KANTECH_ACTIVE_FROM ? Date.parse(env.KANTECH_ACTIVE_FROM) : Infinity;
    for (const event of events) {
        const binding = cardAliasKeys(event.alias).map((alias) => cards.get(alias)).find(Boolean);
        const card = attendanceIdentity(event.alias, binding, profilesByLogin.get(normalizeCardLogin(event.alias)));
        const { occurredAt } = event;
        const invalid = !reader ? 'unknown_reader' : !occurredAt ? 'invalid_time'
            : !event.granted ? 'access_denied' : !card ? 'unknown_card' : null;
        let outcome = invalid ?? 'observed';
        if (reader && card && occurredAt && !invalid && event.captureMode === 'attendance') {
            outcome = 'outside_cutover';
            const cutover = event.captureActiveFrom?.getTime() ?? legacyCutover;
            if (+occurredAt >= cutover && +occurredAt <= Date.now() + 60_000) {
                const roomKey = groupScope ?? legacySessions.find(({ openedAt, closesAt }) =>
                    occurredAt >= openedAt && (!closesAt || occurredAt < closesAt))?.roomKey;
                outcome = 'reader_without_group';
                if (roomKey && reader.direction && entry) {
                    const canResolve = Boolean(groupScope)
                        && (card.isLecturer ? reader.direction === 'ENTRY' : Boolean(card.album));
                    outcome = 'received';
                    data.push({
                        id: event.id, readerId, roomKey, buildingId: entry.buildingId, roomNumber: entry.roomNumber,
                        roomLabel: reader.group?.name ?? entry.label, alias: card.alias, login: card.login, name: card.name, album: card.album,
                        readerDirection: reader.direction, exitReaderId, isLecturer: card.isLecturer,
                        rulesVersion: ATTENDANCE_RULES_VERSION,
                        attendanceCutoffMinutes,
                        attendanceOpenMinutes,
                        scheduleId: card.scheduleId, occurredAt, receivedAt: event.receivedAt,
                        resolution: canResolve ? 'pending' : 'none', retryAt: canResolve ? new Date() : null,
                    });
                }
            }
        }
        const ids = results.get(outcome) ?? [];
        ids.push(event.id);
        results.set(outcome, ids);
    }
    if (data.length) {
        const scopes = new Set(data.map(({ roomKey }) => roomKey));
        for (const scope of [...scopes].sort()) await lockRoom(tx, scope);
        const result = await tx.attendanceScan.createMany({ data, skipDuplicates: true });
        if (result.count) {
            for (const scope of scopes) await projectRoom(tx, scope);
        }
    }
    for (const [outcome, ids] of results) {
        await tx.kantechEvent.updateMany({ where: { id: { in: ids } }, data: { outcome } });
    }
}

function processKantechBatch() {
    const pending = Prisma.sql`"outcome" IS NULL AND (
        "captureMode" = 'observe' OR "captureActiveFrom" IS NOT NULL OR ${env.KANTECH_MODE === 'attendance'}
    )`;
    return attendanceDb.$transaction(async (tx) => {
        const events = await tx.$queryRaw<KantechEvent[]>`
            SELECT * FROM "KantechEvent" WHERE ${pending} AND "readerId" = (
                SELECT "readerId" FROM "KantechEvent" WHERE ${pending} ORDER BY "receivedAt", id LIMIT 1
            ) ORDER BY "receivedAt", id LIMIT 75 FOR UPDATE SKIP LOCKED
        `;
        if (!events.length) return false;
        await ingestScans(tx, events[0].readerId, events);
        return true;
    }, transactionOptions);
}

export function startKantechIngestionJob() {
    if (env.KANTECH_MODE === 'off') return;
    let working = false;
    let cleanupAt = 0;
    setInterval(async () => {
        if (working) return;
        working = true;
        try {
            for (let batch = 0; batch < 5; batch += 1) {
                if (!await processKantechBatch()) break;
            }
            if (Date.now() >= cleanupAt) {
                cleanupAt = Date.now() + 60 * 60 * 1000;
                const receivedAt = { lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) };
                await attendanceDb.kantechEvent.deleteMany({ where: { receivedAt, outcome: { not: null } } });
            }
        } catch {
            console.error('[Kantech] Could not process the reading queue.');
        } finally {
            working = false;
        }
    }, 1_000).unref();
}

export async function resolvePendingScans() {
    const scans = await attendanceDb.attendanceScan.findMany({
        where: { resolution: 'pending', outcome: 'pending', retryAt: { lte: new Date() } },
        orderBy: { retryAt: 'asc' },
        take: 10,
    });
    for (const scan of scans) {
        let candidates: Lesson[];
        try {
            candidates = scan.isLecturer || scan.scheduleId
                ? scan.scheduleId
                    ? await findLessons(scan.scheduleId, scan.occurredAt, undefined, scan.attendanceOpenMinutes)
                    : await findLecturerLessons(scan.login, await attendanceDb.ldapUser.findUnique({
                        where: { username: scan.login }, select: { givenName: true, surname: true },
                    }), scan.occurredAt, undefined, scan.attendanceOpenMinutes)
                : scan.album
                    ? await findStudentLessons(scan.album, scan.occurredAt, undefined, MAX_ATTENDANCE_OPEN_MINUTES)
                    : [];
        } catch {
            await attendanceDb.attendanceScan.updateMany({
                where: { id: scan.id, resolution: 'pending' },
                data: { retryAt: new Date(Date.now() + 15_000) },
            });
            continue;
        }
        const isLecturer = scan.isLecturer ?? Boolean(scan.scheduleId);
        const eligible = isLecturer && scan.rulesVersion === ATTENDANCE_RULES_VERSION
            ? candidates.filter(({ end }) => +scan.occurredAt < attendanceDeadline(end, scan.attendanceCutoffMinutes))
            : candidates;
        await attendanceDb.$transaction(async (tx) => {
            await lockRoom(tx, scan.roomKey);
            if (isLecturer) await lockLecturerAttendance(tx, scan.login);
            const available = isLecturer ? await lessonsAvailableInRoom(tx, scan.login, scan.roomKey, eligible) : eligible;
            const resolution = available.length > 1 && isLecturer ? 'choose_lesson'
                : available.length ? 'matched'
                : eligible.length ? 'room_in_use'
                : isLecturer && candidates.length ? 'attendance_cutoff' : 'no_match';
            const updated = await tx.attendanceScan.updateMany({
                where: { id: scan.id, resolution: 'pending' },
                data: { resolution, candidates: available, retryAt: null },
            });
            if (!updated.count) return;
            await projectRoom(tx, scan.roomKey);
        }, transactionOptions);
    }
}

export function startAttendanceJob() {
    if (env.KANTECH_MODE === 'off') return;
    let working = false;
    setInterval(async () => {
        if (working) return;
        working = true;
        try {
            await resolvePendingScans();
        } catch {
            console.error('[Attendance] Could not resolve queued attendance scans.');
        } finally {
            working = false;
        }
    }, 2_000).unref();
}
