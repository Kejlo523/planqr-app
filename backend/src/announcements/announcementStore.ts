import { randomUUID } from 'node:crypto';
import { PrismaClient, type RemoteAnnouncement } from '@prisma/client';
import { env } from '../config/env';
import { broadcastTabletCommand } from '../services/tabletStreamService';
import {
    announcementTargetsRoom, byAnnouncementPriority, canonicalTargets, isAnnouncementActive, unknownTargets,
    type AnnouncementInput,
} from './announcements';
import { crawlPlanRooms, planRoomSearch, planStructure, type PlanRoom, type RoomSearch } from './planRooms';

export const announcementDb = new PrismaClient();

const DAY = 24 * 60 * 60 * 1000;
let refreshing: Promise<{ rooms: number; queries: number }> | undefined;

export class AnnouncementError extends Error {
    constructor(readonly status: number, message: string, readonly details?: unknown) {
        super(message);
    }
}

export const planScheduleUrl = () => env.ZUT_ATTENDANCE_SCHEDULE_URL ?? env.ZUT_SCHEDULE_STUDENT_URL;

export async function listPlanRooms(): Promise<PlanRoom[]> {
    return announcementDb.planRoom.findMany({
        select: { id: true, faculty: true, building: true, room: true }, orderBy: { id: 'asc' },
    });
}

export async function planSummary() {
    const [rooms, latest] = await Promise.all([
        listPlanRooms(),
        announcementDb.planRoom.aggregate({ _max: { refreshedAt: true } }),
    ]);
    return {
        refreshedAt: latest._max.refreshedAt?.toISOString() ?? null,
        refreshing: Boolean(refreshing),
        rooms: rooms.length,
        ...planStructure(rooms),
    };
}

/** Reads every room from the plan and replaces the cached list. Concurrent calls share one crawl. */
export function refreshPlanRooms(search: RoomSearch = planRoomSearch(planScheduleUrl())) {
    refreshing ??= (async () => {
        try {
            const { rooms, queries } = await crawlPlanRooms(search, { pauseMs: 20 });
            if (!rooms.length) throw new Error('The plan returned no rooms');
            const refreshedAt = new Date();
            await announcementDb.$transaction([
                announcementDb.planRoom.deleteMany({ where: { id: { notIn: rooms.map(({ id }) => id) } } }),
                ...rooms.map((room) => announcementDb.planRoom.upsert({
                    where: { id: room.id }, create: { ...room, refreshedAt }, update: { ...room, refreshedAt },
                })),
            ]);
            console.info(`[Announcements] Read ${rooms.length} plan rooms in ${queries} queries.`);
            return { rooms: rooms.length, queries };
        } finally {
            refreshing = undefined;
        }
    })();
    return refreshing;
}

export function startPlanRoomJob() {
    const run = async () => {
        const latest = await announcementDb.planRoom.aggregate({ _max: { refreshedAt: true } });
        const refreshedAt = latest._max.refreshedAt?.getTime() ?? 0;
        if (Date.now() - refreshedAt < DAY) return;
        await refreshPlanRooms();
    };
    const check = () => void run().catch(() => console.warn('[Announcements] Plan rooms could not be refreshed.'));
    setTimeout(check, 30_000).unref();
    setInterval(check, 60 * 60 * 1000).unref();
}

export const announcementView = (announcement: RemoteAnnouncement, now = new Date()) => ({
    id: announcement.id,
    title: announcement.title,
    body: announcement.body,
    color: announcement.color,
    priority: announcement.priority,
    scope: announcement.scope,
    targets: announcement.targets,
    startsAt: announcement.startsAt.toISOString(),
    endsAt: announcement.endsAt?.toISOString() ?? null,
    createdAt: announcement.createdAt.toISOString(),
    source: announcement.source,
    cancelledAt: announcement.cancelledAt?.toISOString() ?? null,
    status: announcement.cancelledAt ? 'cancelled'
        : announcement.endsAt && +announcement.endsAt <= +now ? 'ended'
            : +announcement.startsAt > +now ? 'scheduled' : 'active',
});

const notifyTablets = (reason: string) => broadcastTabletCommand({
    type: 'announcements-updated', issuedAt: new Date().toISOString(), reason,
});

export async function createAnnouncement(input: AnnouncementInput, source: { name: string; ip: string | null }) {
    const rooms = await listPlanRooms();
    // Targets are checked once the plan has been read; until then they are stored as given.
    if (rooms.length) {
        const unknown = unknownTargets(input, rooms);
        if (unknown.length) {
            throw new AnnouncementError(400, 'Nieznane cele w planie: ' + unknown.join(', '), { unknownTargets: unknown });
        }
    }
    const now = new Date();
    const startsAt = input.startsAt ? new Date(input.startsAt) : now;
    const endsAt = input.endsAt ? new Date(input.endsAt) : null;
    if (endsAt && +endsAt <= +now) throw new AnnouncementError(400, 'Koniec komunikatu już minął');
    const created = await announcementDb.remoteAnnouncement.create({ data: {
        id: randomUUID(), title: input.title, body: input.body, color: input.color, priority: input.priority,
        scope: input.scope, targets: rooms.length ? canonicalTargets(input, rooms) : input.targets,
        startsAt, endsAt, source: source.name, sourceIp: source.ip,
    } });
    notifyTablets('announcement-created');
    return created;
}

export async function cancelAnnouncement(id: string, by: string) {
    const announcement = await announcementDb.remoteAnnouncement.findUnique({ where: { id } });
    if (!announcement) throw new AnnouncementError(404, 'Komunikat nie istnieje');
    if (announcement.cancelledAt) return announcement;
    const cancelled = await announcementDb.remoteAnnouncement.update({
        where: { id }, data: { cancelledAt: new Date(), cancelledBy: by },
    });
    notifyTablets('announcement-cancelled');
    return cancelled;
}

/** Announcements that have not ended or been cancelled, including scheduled ones. */
export function currentAnnouncements(now = new Date()) {
    return announcementDb.remoteAnnouncement.findMany({
        where: { cancelledAt: null, OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
    });
}

/** Active announcements for a tablet room, highest priority first. */
export async function announcementsForRoom(room: string, now = new Date()) {
    return (await currentAnnouncements(now))
        .filter((announcement) => isAnnouncementActive(announcement, now) && announcementTargetsRoom(announcement, room))
        .sort(byAnnouncementPriority);
}
