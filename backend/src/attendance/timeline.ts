import { z } from 'zod';

export const lessonSchema = z.object({
    key: z.string(),
    id: z.string(),
    title: z.string(),
    group: z.string().nullable().optional(),
    room: z.string().optional(),
    teacherScheduleId: z.string().optional(),
    teacherName: z.string().optional(),
    start: z.string().datetime(),
    end: z.string().datetime(),
});

export type Lesson = z.infer<typeof lessonSchema>;

export interface Scan {
    id: string;
    readerId: string;
    roomKey: string;
    roomLabel: string;
    alias: string;
    login: string;
    name: string;
    album: string | null;
    scheduleId: string | null;
    isLecturer?: boolean | null;
    readerDirection?: 'ENTRY' | 'EXIT' | null;
    exitReaderId?: string | null;
    occurredAt: Date;
    candidates: Lesson[];
    selectedKey: string | null;
    resolution: string;
    outcome?: string;
    rulesVersion?: number;
    attendanceCutoffMinutes?: number;
    attendanceOpenMinutes?: number;
    selectedAt?: Date | null;
}

export interface Member {
    login: string;
    name: string;
    album: string | null;
    firstAt: Date;
    lastAt: Date;
    count: number;
}

export interface Session {
    key: string;
    lesson: Lesson;
    opener: Scan;
    openedAt: Date;
    closesAt: Date | null;
    members: Map<string, Member>;
    ambiguousFrom?: Date;
}

const MINUTE = 60_000;
const READER_DEBOUNCE = 3_000;
const SINGLE_READER_CLOSE_DELAY = 60_000;
export const REOPEN_DELAY = 60_000;

export const ATTENDANCE_RULES_VERSION = 2;
export const MANUAL_ATTENDANCE_OPEN = 'manual_open';
export const MANUAL_ATTENDANCE_CLOSE = 'manual_close';
export const DEFAULT_ATTENDANCE_CUTOFF_MINUTES = 30;
export const DEFAULT_ATTENDANCE_OPEN_MINUTES = 15;
export const attendanceDeadline = (end: string, minutes = DEFAULT_ATTENDANCE_CUTOFF_MINUTES) =>
    Date.parse(end) - minutes * MINUTE;
export const isLessonOpenableAt = (lesson: Lesson, at: Date | number, minutes = DEFAULT_ATTENDANCE_OPEN_MINUTES) =>
    Number(at) >= Date.parse(lesson.start) - minutes * MINUTE && Number(at) < Date.parse(lesson.end);
export const openableLessons = (lessons: Lesson[], at: Date, minutes = DEFAULT_ATTENDANCE_OPEN_MINUTES) =>
    lessons.filter((lesson) => isLessonOpenableAt(lesson, at, minutes));
const normalizeLessonText = (value: string | null | undefined) => (value ?? '').normalize('NFKC')
    .toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/[^a-z0-9]/g, '');
export function sameLesson(left: Lesson, right: Lesson) {
    if (left.key === right.key || (left.id === right.id && left.start === right.start)) return true;
    const sameOptional = (a: string | null | undefined, b: string | null | undefined) =>
        !a && !b || Boolean(a && b && normalizeLessonText(a) === normalizeLessonText(b));
    return Boolean(left.room && right.room) && normalizeLessonText(left.title) !== ''
        && left.start === right.start && left.end === right.end
        && normalizeLessonText(left.room) === normalizeLessonText(right.room)
        && normalizeLessonText(left.title) === normalizeLessonText(right.title)
        && sameOptional(left.group, right.group)
        && sameOptional(left.teacherName, right.teacherName);
}
export const readerGroupScope = (id: number) => `group:${id}`;
export const isReaderGroupScope = (scope: string) => scope.startsWith('group:');

export function buildTimeline(scans: Scan[], legacyManualCloses: ReadonlyMap<string, Date>) {
    const sessions = new Map<string, Session>();
    const outcomes = new Map<string, string>();
    const previousTap = new Map<string, number>();
    // When each list was last closed by its lecturer, to keep a minute between closing and reopening it.
    const lastClosedAt = new Map<string, number>();
    let active: Session | undefined;
    let openedAt = 0;
    const panelOrder = (scan: Scan) => scan.resolution === MANUAL_ATTENDANCE_CLOSE ? 0
        : scan.resolution === MANUAL_ATTENDANCE_OPEN ? 1 : 2;

    const events = scans.flatMap((scan) => scan.selectedAt && +scan.selectedAt > +scan.occurredAt
        ? [
            { scan, at: +scan.occurredAt, intentOnly: true },
            { scan, at: +scan.selectedAt, intentOnly: false },
        ]
        : [{ scan, at: +scan.occurredAt, intentOnly: false }])
        .sort((a, b) => a.at - b.at || panelOrder(a.scan) - panelOrder(b.scan)
            || (a.scan.readerDirection ?? '').localeCompare(b.scan.readerDirection ?? '')
            || Number(Boolean(b.scan.isLecturer)) - Number(Boolean(a.scan.isLecturer)) || a.scan.id.localeCompare(b.scan.id));

    for (const { scan, at, intentOnly } of events) {
        if (active?.closesAt && at >= active.closesAt.getTime()) {
            active = undefined;
        }
        if (intentOnly) {
            if (active && scan.candidates.some((lesson) => lesson.key !== active!.lesson.key
                && isLessonOpenableAt(lesson, at, scan.attendanceOpenMinutes))) {
                active.ambiguousFrom ??= new Date(at);
            }
            continue;
        }
        if (scan.resolution === MANUAL_ATTENDANCE_CLOSE) {
            if (active && active.opener.login === scan.login && active.key === scan.selectedKey) {
                active.closesAt = new Date(at);
                lastClosedAt.set(active.key, at);
                active = undefined;
                outcomes.set(scan.id, 'closed');
            } else {
                outcomes.set(scan.id, 'already_closed');
            }
            continue;
        }
        // Historical taps rejected before reopening was supported must not reopen lists on replay.
        if (scan.outcome === 'already_closed') {
            outcomes.set(scan.id, 'already_closed');
            continue;
        }
        const fromPanel = scan.resolution === MANUAL_ATTENDANCE_OPEN;
        if (fromPanel && active) {
            outcomes.set(scan.id, 'room_in_use');
            continue;
        }
        const owner = active?.opener.login === scan.login;
        const currentSession = active?.opener.rulesVersion === ATTENDANCE_RULES_VERSION;
        const grouped = isReaderGroupScope(scan.roomKey);
        const singleReaderClose = owner && scan.readerDirection === 'ENTRY' &&
            (grouped ? scan.exitReaderId === scan.readerId
                : active?.opener.exitReaderId === scan.readerId && active.opener.readerId === scan.readerId);
        const tapKey = scan.readerDirection ? JSON.stringify([scan.readerId, scan.login]) : scan.alias;
        const previous = previousTap.get(tapKey);
        if (!fromPanel && !singleReaderClose && previous !== undefined && at - previous < READER_DEBOUNCE) {
            outcomes.set(scan.id, 'repeat_tap');
            continue;
        }
        const isLecturer = scan.isLecturer ?? Boolean(scan.scheduleId);
        if (active) {
            previousTap.set(tapKey, at);
            if (isLecturer && scan.resolution === 'pending') {
                active.ambiguousFrom ??= new Date(at);
            }
            if (isLecturer && !owner) {
                if (scan.resolution === 'pending') {
                    outcomes.set(scan.id, 'pending');
                    continue;
                }
                if (scan.candidates.some((lesson) => !sameLesson(lesson, active!.lesson)
                    && isLessonOpenableAt(lesson, at, scan.attendanceOpenMinutes))) {
                    active.ambiguousFrom ??= new Date(at);
                    outcomes.set(scan.id, 'room_in_use');
                    continue;
                }
            }
            if (owner) {
                const hasAnotherEligibleLesson = scan.candidates.some((lesson) => {
                    const deadline = scan.rulesVersion === ATTENDANCE_RULES_VERSION
                        ? attendanceDeadline(lesson.end, scan.attendanceCutoffMinutes) : Date.parse(lesson.end);
                    return lesson.key !== active!.lesson.key
                        && isLessonOpenableAt(lesson, at, scan.attendanceOpenMinutes)
                        && at < deadline;
                });
                if (hasAnotherEligibleLesson && !scan.selectedKey) {
                    active.ambiguousFrom ??= new Date(at);
                    outcomes.set(scan.id, 'choose_lesson');
                    continue;
                }
                if (hasAnotherEligibleLesson && scan.selectedKey !== active.lesson.key) {
                    active.ambiguousFrom ??= new Date(at);
                    outcomes.set(scan.id, 'room_in_use');
                    continue;
                }
            }
            if (!isLecturer && scan.album && scan.resolution !== 'none') {
                if (scan.resolution === 'pending') {
                    outcomes.set(scan.id, 'pending');
                    continue;
                }
                const { attendanceOpenMinutes, attendanceCutoffMinutes } = active.opener;
                const deadline = currentSession
                    ? (lesson: Lesson) => attendanceDeadline(lesson.end, attendanceCutoffMinutes)
                    : (lesson: Lesson) => Date.parse(lesson.end);
                const studentLessons = scan.candidates.filter((lesson) =>
                    isLessonOpenableAt(lesson, scan.occurredAt, attendanceOpenMinutes)
                    && +scan.occurredAt < deadline(lesson),
                );
                if (studentLessons.length !== 1 || !sameLesson(studentLessons[0], active.lesson)) {
                    outcomes.set(scan.id, studentLessons.length ? 'ambiguous_lesson' : 'no_match');
                    continue;
                }
            } else if (!isLecturer && active.ambiguousFrom && at >= active.ambiguousFrom.getTime()) {
                outcomes.set(scan.id, 'ambiguous_lesson');
                continue;
            }
            const exitReaderId = active.opener.exitReaderId;
            if (singleReaderClose && at - openedAt < SINGLE_READER_CLOSE_DELAY) {
                outcomes.set(scan.id, 'close_too_soon');
                continue;
            }
            const atExit = scan.readerDirection === 'EXIT' && (grouped || scan.readerId === exitReaderId);
            if (owner && (singleReaderClose || atExit || (!currentSession && !exitReaderId))) {
                active.closesAt = scan.occurredAt;
                lastClosedAt.set(active.key, at);
                active = undefined;
                outcomes.set(scan.id, 'closed');
                continue;
            }
            const atEntry = scan.readerDirection === 'ENTRY' && (grouped || scan.readerId === active.opener.readerId);
            if ((grouped || exitReaderId) && !atEntry && !(currentSession && atExit)) {
                outcomes.set(scan.id, scan.readerDirection === 'EXIT' ? 'exit_ignored' : 'wrong_entry_reader');
                continue;
            }
            if (currentSession ? owner : exitReaderId && (owner || isLecturer)) {
                outcomes.set(scan.id, owner ? 'repeat_tap' : 'room_in_use');
                continue;
            }
            const member = active.members.get(scan.login);
            if (member) {
                if (currentSession || exitReaderId) {
                    outcomes.set(scan.id, 'repeat_tap');
                    continue;
                }
                member.lastAt = scan.occurredAt;
                member.count++;
            } else {
                active.members.set(scan.login, {
                    login: scan.login, name: scan.name, album: scan.album,
                    firstAt: scan.occurredAt, lastAt: scan.occurredAt, count: 1,
                });
            }
            outcomes.set(scan.id, 'recorded');
            continue;
        }
        if (scan.readerDirection === 'EXIT') {
            outcomes.set(scan.id, 'exit_ignored');
            continue;
        }
        if (!isLecturer) {
            outcomes.set(scan.id, 'no_session');
            continue;
        }

        const currentRules = scan.rulesVersion === ATTENDANCE_RULES_VERSION;
        const endOfAttendance = currentRules
            ? (end: string) => attendanceDeadline(end, scan.attendanceCutoffMinutes)
            : Date.parse;
        const eligible = scan.candidates.filter((lesson) =>
            isLessonOpenableAt(lesson, at, scan.attendanceOpenMinutes) && at < endOfAttendance(lesson.end),
        );
        const lesson = scan.selectedKey
            ? eligible.find(({ key }) => key === scan.selectedKey)
            : eligible.length === 1 ? eligible[0] : undefined;
        if (!lesson) {
            const noLesson = ['pending', 'attendance_cutoff', 'room_in_use'].includes(scan.resolution)
                ? scan.resolution : 'no_match';
            outcomes.set(scan.id, eligible.length > 1 ? 'choose_lesson' : noLesson);
            continue;
        }
        const key = JSON.stringify([scan.roomKey, scan.login, lesson.key]);
        const existing = sessions.get(key);
        if (existing && !currentRules) {
            outcomes.set(scan.id, 'already_closed');
            continue;
        }
        const closedAt = lastClosedAt.get(key);
        // Openings decided before the cooldown existed keep their outcome on replay.
        if (closedAt !== undefined && at - closedAt < REOPEN_DELAY && scan.outcome !== 'opened') {
            outcomes.set(scan.id, 'reopen_too_soon');
            continue;
        }
        const plannedEnd = !currentRules && scan.exitReaderId ? null : new Date(endOfAttendance(lesson.end));
        const manualEnd = legacyManualCloses.get(key);
        const closesAt = manualEnd && (at < +manualEnd || (!existing && at === +manualEnd))
            && (!plannedEnd || manualEnd < plannedEnd)
            ? manualEnd : plannedEnd;
        active = existing ?? { key, lesson, opener: scan, openedAt: new Date(at), closesAt, members: new Map() };
        active.closesAt = closesAt;
        active.ambiguousFrom = undefined;
        openedAt = at;
        if (!fromPanel) previousTap.set(tapKey, at);
        sessions.set(key, active);
        outcomes.set(scan.id, 'opened');
    }
    return { sessions, outcomes };
}
