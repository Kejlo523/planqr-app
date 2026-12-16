import type {
  AttendanceListStatus,
  AttendanceStudentSource,
  LessonAttendanceList,
  LessonAttendanceStudent,
} from "../../services/attendanceService";

export type AttendanceSource = "scanner" | "manual";
export type AttendanceDraftStatus = "idle" | "open" | "closed";

export const attendanceStatusLabel: Record<AttendanceDraftStatus, string> = {
  open: "Lista otwarta",
  closed: "Lista zamknięta",
  idle: "Gotowa do otwarcia",
};

export interface AttendanceRow {
  id: string;
  userId?: number;
  albumNumber: string;
  username?: string;
  displayName?: string;
  givenName?: string | null;
  surname?: string | null;
  cardHex?: string;
  enteredAt: string | null;
  source: AttendanceSource;
  firstScannedAt?: string;
  lastScannedAt?: string;
  lastAccess?: string;
  status?: string;
  scanCount?: number;
}

export interface AttendanceDraft {
  status: AttendanceDraftStatus;
  sessionId?: number | null;
  simulated?: boolean;
  lessonId?: string | null;
  title?: string;
  lessonStart?: string;
  lessonEnd?: string;
  room?: string;
  group?: string | null;
  exitReaderId?: string | null;
  readerGroup?: boolean;
  readersOffline?: boolean;
  rows: AttendanceRow[];
  loadedAt?: string | null;
  doorId?: string | null;
  lecturerUsername?: string | null;
  lecturerDisplayName?: string | null;
  lecturerCardHex?: string | null;
  openedAt?: string | null;
  closedAt?: string | null;
  totalScans?: number;
  totalPresent?: number;
  truncated?: boolean;
}

const normalizeKey = (value?: string | number | null) =>
  String(value ?? "").trim().toLowerCase();

const hashSeed = (value: string) =>
  value.split("").reduce((sum, char, index) => sum + char.charCodeAt(0) * (index + 1), 0);

const buildRowId = (prefix: string, seed: string, index = 0) =>
  `${prefix}-${hashSeed(`${seed}-${index}`)}-${index}`;

export const resolveAttendanceDoorId = (
  _login?: string | null,
  room?: string | null,
) => room?.trim() || null;

export const getAttendanceScannerLink = resolveAttendanceDoorId;

export const hasAttendanceScanner = (
  login?: string | null,
  room?: string | null,
) => Boolean(resolveAttendanceDoorId(login, room));

export const createAttendanceDraft = (
  lessonId?: string | number | null,
  room?: string | null,
): AttendanceDraft => {
  const normalizedLessonId = normalizeKey(lessonId);

  return {
    status: "idle",
    sessionId: null,
    lessonId: normalizedLessonId || null,
    rows: [],
    loadedAt: null,
    doorId: room?.trim() || null,
    lecturerUsername: null,
    lecturerDisplayName: null,
    lecturerCardHex: null,
    openedAt: null,
    closedAt: null,
    totalScans: 0,
    totalPresent: 0,
    truncated: false,
  };
};

const resolveDraftStatus = (status: AttendanceListStatus): AttendanceDraftStatus =>
  status === "open" ? "open" : "closed";

const resolveRowSource = (source: AttendanceStudentSource): AttendanceSource =>
  source === "manual" ? "manual" : "scanner";

export const createScannerAttendanceRows = (
  students: LessonAttendanceStudent[],
): AttendanceRow[] =>
  students.map((student, index) => ({
    id: buildRowId(
      student.source,
      `${student.id}-${student.studentId}-${student.firstScannedAt}-${student.lastScannedAt}`,
      index,
    ),
    userId: student.userId,
    albumNumber: student.albumNumber,
    username: student.username,
    displayName: student.displayName,
    givenName: student.givenName,
    surname: student.surname,
    cardHex: student.cardHex,
    enteredAt: student.enteredAt,
    source: resolveRowSource(student.source),
    firstScannedAt: student.firstScannedAt,
    lastScannedAt: student.lastScannedAt,
    lastAccess: student.lastAccess,
    status: student.status,
    scanCount: student.scanCount,
  }));

export const createManualAttendanceRow = (
  albumNumber: string,
  enteredAt: string | null,
): AttendanceRow => ({
  id: buildRowId("manual", `${albumNumber}-${enteredAt ?? "none"}-${Date.now()}`),
  albumNumber,
  enteredAt,
  source: "manual",
});

export const applyAttendanceListToDraft = (
  current: AttendanceDraft,
  attendanceList: LessonAttendanceList,
): AttendanceDraft => ({
  ...current,
  status: resolveDraftStatus(attendanceList.status),
  sessionId: attendanceList.sessionId,
  simulated: attendanceList.simulated,
  title: attendanceList.title,
  lessonStart: attendanceList.lessonStart,
  lessonEnd: attendanceList.lessonEnd,
  room: attendanceList.room,
  group: attendanceList.group,
  exitReaderId: attendanceList.exitReaderId,
  readerGroup: attendanceList.readerGroup,
  readersOffline: attendanceList.readersOffline,
  rows: createScannerAttendanceRows(attendanceList.students),
  loadedAt: attendanceList.generatedAt,
  doorId: attendanceList.doorId,
  lecturerUsername: attendanceList.lecturerUsername,
  lecturerDisplayName: attendanceList.lecturerDisplayName,
  lecturerCardHex: attendanceList.lecturerCardHex,
  openedAt: attendanceList.openedAt,
  closedAt: attendanceList.closedAt,
  totalScans: attendanceList.totalScans,
  totalPresent: attendanceList.totalPresent,
  truncated: attendanceList.truncated,
});
