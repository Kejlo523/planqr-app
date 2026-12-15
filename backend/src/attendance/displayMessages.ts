import { DateTime } from 'luxon';
import { attendanceNotification } from './attendanceNotification';
import { CAMPUS_ZONE } from './scheduleTime';
import type { Lesson } from './timeline';

export type DisplayTone = 'success' | 'info' | 'warning';

export interface DisplayMessage {
    id: string;
    readerId: string;
    tone: DisplayTone;
    greeting: string;
    text: string;
    occurredAt: string;
}

export interface DisplayScan {
    id: string;
    readerId: string;
    outcome: string;
    login: string;
    album: string | null;
    isLecturer: boolean | null;
    scheduleId: string | null;
    buildingId: string;
    roomNumber: string;
    roomLabel: string;
    occurredAt: Date;
    attendanceCutoffMinutes: number;
}

export interface DisplayContext {
    givenName?: string | null;
    /** Title of the list the scan opened, closed or was recorded on. */
    sessionTitle?: string | null;
    /** The student's lessons around the scan; `null` when the schedule could not be read. */
    lessons?: Lesson[] | null;
}

/** Student outcomes for which the display tells the student where their lesson is. */
export const STUDENT_HINT_OUTCOMES: ReadonlySet<string> = new Set(['no_session', 'no_match', 'ambiguous_lesson']);

const roomKey = (value: string) => value.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Compares the plan's room with the reader's building and room, or with the RCP group name
 * when the reader belongs to a group (group readers have no building or room of their own).
 */
export function isSameRoom(lessonRoom: string | undefined, scan: Pick<DisplayScan, 'buildingId' | 'roomNumber' | 'roomLabel'>) {
    const lesson = lessonRoom ? roomKey(lessonRoom) : '';
    return Boolean(lesson) && [scan.buildingId + scan.roomNumber, scan.roomLabel]
        .some((value) => roomKey(value) === lesson);
}

/** Card names are free-form labels, so only the directory's given name is trusted as a first name. */
export const firstName = (givenName: string | null | undefined) => givenName?.trim().split(/\s+/)[0] ?? '';

const clock = (iso: string) => DateTime.fromISO(iso, { zone: CAMPUS_ZONE }).toFormat('HH:mm');
const withTitle = (text: string, title?: string | null) => title ? `${text} · ${title}` : text;

/** The lesson the student should go to: the earliest one that has not ended yet. */
export function nextLesson(lessons: Lesson[], at: Date) {
    return [...lessons]
        .filter((lesson) => Date.parse(lesson.end) > +at)
        .sort((a, b) => a.start.localeCompare(b.start) || a.key.localeCompare(b.key))[0];
}

function studentText(scan: DisplayScan, context: DisplayContext): { tone: DisplayTone; text: string } | null {
    switch (scan.outcome) {
        case 'recorded':
            return { tone: 'success', text: withTitle('obecność zapisana', context.sessionTitle) };
        case 'repeat_tap':
            return { tone: 'success', text: 'obecność już zapisana' };
    }
    if (!STUDENT_HINT_OUTCOMES.has(scan.outcome)) return null;
    if (context.lessons === null) return { tone: 'warning', text: 'brak otwartej listy w tej sali' };
    const lesson = nextLesson(context.lessons ?? [], scan.occurredAt);
    if (!lesson) return { tone: 'warning', text: 'nie masz teraz zajęć' };
    if (isSameRoom(lesson.room, scan)) {
        return { tone: 'info', text: withTitle('prowadzący nie otworzył jeszcze listy', lesson.title) };
    }
    const place = lesson.room ? `masz zajęcia w ${lesson.room}` : 'masz zajęcia w innej sali';
    return { tone: 'info', text: `${place} · ${lesson.title} (${clock(lesson.start)})` };
}

function lecturerText(scan: DisplayScan, context: DisplayContext): { tone: DisplayTone; text: string } | null {
    const notification = attendanceNotification(scan);
    switch (scan.outcome) {
        case 'opened':
            return { tone: 'success', text: withTitle('lista obecności otwarta', context.sessionTitle) };
        case 'attendance_cutoff':
            return { tone: 'warning', text: notification!.message };
        case 'closed':
            return { tone: 'success', text: withTitle('lista obecności zamknięta', context.sessionTitle) };
        case 'choose_lesson':
            return { tone: 'info', text: 'wybierz zajęcia w aplikacji PlanQR' };
        case 'close_too_soon':
            return { tone: 'info', text: 'lista jest otwarta, odbij kartę później, aby ją zamknąć' };
        case 'already_closed':
            return { tone: 'warning', text: 'lista tych zajęć jest już zamknięta' };
        case 'room_in_use':
            return { tone: 'warning', text: 'w tej sali trwa lista innego prowadzącego' };
        case 'no_match':
            return { tone: 'warning', text: 'nie masz teraz zajęć do otwarcia listy' };
        default:
            return null;
    }
}

/** Builds the reader display text for a resolved scan, or `null` while it is pending or not shown. */
export function displayMessage(scan: DisplayScan, context: DisplayContext = {}): DisplayMessage | null {
    const isLecturer = scan.isLecturer ?? Boolean(scan.scheduleId);
    const result = isLecturer ? lecturerText(scan, context) : studentText(scan, context);
    if (!result) return null;
    const name = firstName(context.givenName);
    return {
        id: scan.id,
        readerId: scan.readerId,
        tone: result.tone,
        greeting: name ? `Cześć, ${name}` : 'Cześć',
        text: result.text,
        occurredAt: scan.occurredAt.toISOString(),
    };
}
