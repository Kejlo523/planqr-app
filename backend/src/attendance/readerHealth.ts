import type { PrismaClient } from '@prisma/client';

/**
 * The worker reports each reader at least every 10 seconds. A reader without a fresh, connected report is treated as
 * offline: SmartService or the worker is down, so card scans do not reach PlanQR until the connection returns.
 */
export const READER_REPORT_STALE_MS = 45_000;

export const READERS_OFFLINE_WARNING =
    'Czytnik nie łączy się z systemem obecności. Odbicie karty może nie zostać zapisane.';

type ReaderStatus = { readerId: string; state: string; checkedAt: Date };

/** Reader ids whose last report is missing, failed or older than the stale limit. */
export function offlineReaders(readerIds: readonly string[], statuses: readonly ReaderStatus[], now = new Date()) {
    const byReader = new Map(statuses.map((status) => [status.readerId, status]));
    return [...new Set(readerIds)].filter((readerId) => {
        const status = byReader.get(readerId);
        return !status || status.state !== 'connected' || now.getTime() - status.checkedAt.getTime() > READER_REPORT_STALE_MS;
    });
}

export async function readersOffline(database: PrismaClient, readerIds: readonly string[], now = new Date()) {
    if (!readerIds.length) return false;
    const statuses = await database.kantechReaderStatus.findMany({
        where: { readerId: { in: [...readerIds] } }, select: { readerId: true, state: true, checkedAt: true },
    });
    return offlineReaders(readerIds, statuses, now).length > 0;
}

const groupScope = /^group:(\d+)$/;

/** Readers that record a session: its reader group, or the entry and exit readers it was opened with. */
export async function sessionReaderIds(
    database: PrismaClient,
    session: { roomKey: string | null; readerId: string | null; exitReaderId: string | null },
) {
    const group = session.roomKey ? groupScope.exec(session.roomKey) : null;
    if (group) {
        const readers = await database.attendanceReader.findMany({ where: { groupId: Number(group[1]) }, select: { id: true } });
        return readers.map(({ id }) => id);
    }
    return [session.readerId, session.exitReaderId].filter((id): id is string => Boolean(id));
}
