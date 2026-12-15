export type AttendanceListStatus = "open" | "closed" | "sent" | string;
export type AttendanceStudentSource = "scanner" | "manual";

export interface LessonAttendanceStudent {
  id: number;
  userId: number;
  studentId: string;
  albumNumber: string;
  username: string;
  displayName: string;
  givenName: string | null;
  surname: string | null;
  cardHex: string;
  present: true;
  source: AttendanceStudentSource;
  status: string;
  firstScannedAt: string;
  lastScannedAt: string;
  lastAccess: string;
  enteredAt: string;
  scanCount: number;
}

export interface LessonAttendanceList {
  status: AttendanceListStatus;
  sessionId: number | null;
  dydaktykId: number | null;
  simulated?: boolean;
  title?: string;
  lessonStart?: string;
  lessonEnd?: string;
  room?: string;
  group?: string | null;
  exitReaderId?: string | null;
  readerGroup?: boolean;
  lecturerId: string | null;
  lecturerUsername: string;
  lecturerDisplayName: string;
  lecturerCardHex: string;
  doorId: string | null;
  openedAt: string;
  closedAt: string | null;
  from: string;
  to: string;
  generatedAt: string;
  totalScans: number;
  totalPresent: number;
  truncated: boolean;
  students: LessonAttendanceStudent[];
}

export interface AttendanceNotification {
  id: string;
  outcome: "opened" | "attendance_cutoff";
  message: string;
  occurredAt: string;
}

interface FetchLessonAttendanceListParams {
  lessonId?: string | null;
  doorId?: string | null;
  sessionId?: number | null;
  from?: string | null;
  to?: string | null;
  teacher?: string | null;
  signal?: AbortSignal;
}

interface AddAttendanceSessionUserParams {
  username: string;
  cardHex?: string | null;
  enteredAt?: string | null;
  lastAccess?: string | null;
}

const getErrorText = async (response: Response) => {
  const errorText = await response.text();
  return `${response.status} ${errorText}`;
};

export const fetchLessonAttendanceList = async ({
  lessonId,
  doorId,
  sessionId,
  from,
  to,
  teacher,
  signal,
}: FetchLessonAttendanceListParams): Promise<LessonAttendanceList | null> => {
  const params = new URLSearchParams();

  if (lessonId) params.set("lesson_id", lessonId);
  if (teacher) params.set("teacher", teacher);
  if (sessionId) {
    params.set("session_id", String(sessionId));
  }

  if (doorId) {
    params.set("door_id", doorId);
  }

  if (from) {
    params.set("from", from);
  }

  if (to) {
    params.set("to", to);
  }

  const response = await fetch(
    `/api/attendance/list?${params.toString()}`,
    {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      signal,
    },
  );

  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to fetch attendance list: ${await getErrorText(response)}`);
  }

  return response.json();
};

export async function fetchAttendanceNotifications(
  since: string,
  signal: AbortSignal,
): Promise<AttendanceNotification[]> {
  const params = new URLSearchParams({ since });
  const response = await fetch(`/api/attendance/notifications?${params.toString()}`, {
    credentials: "include",
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch attendance notifications: ${await getErrorText(response)}`);
  }
  const notifications: unknown = await response.json();
  if (!Array.isArray(notifications)) throw new Error("Nieprawidłowy format komunikatów obecności.");
  return notifications as AttendanceNotification[];
}

export interface PendingAttendanceScan {
  id: string;
  room: string;
  occurredAt: string;
  outcome: string;
  selectedKey: string | null;
  choices: { key: string; id: string; title: string; group?: string | null; start: string; end: string }[];
}

export async function fetchPendingAttendance(signal: AbortSignal): Promise<PendingAttendanceScan[]> {
  const response = await fetch("/api/attendance/pending", { credentials: "include", cache: "no-store", signal });
  if (!response.ok) throw new Error(await getErrorText(response));
  return response.json();
}

export async function chooseAttendanceLesson(scanId: string, key: string): Promise<{ outcome: string; message: string }> {
  const response = await fetch("/api/attendance/pending/" + encodeURIComponent(scanId) + "/choose", {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
  });
  const result = await response.json().catch(() => null);
  if ((response.ok || response.status === 409) && result && typeof result.outcome === "string") return result;
  if (!response.ok) throw new Error(await getErrorText(response));
  throw new Error("Nie udało się odczytać wyniku wyboru zajęć.");
}

export interface AttendanceOpeningOptions {
  attendanceOpenMinutes: number;
  attendanceCutoffMinutes: number;
  readerGroups: { id: number; name: string }[];
}

export async function fetchAttendanceOpeningOptions(signal: AbortSignal): Promise<AttendanceOpeningOptions> {
  const response = await fetch("/api/attendance/opening-options", {
    credentials: "include", cache: "no-store", signal,
  });
  if (!response.ok) throw new Error(await getErrorText(response));
  return response.json();
}

export async function openAttendanceSession(
  lessonId: string,
  lessonStart: string,
  readerGroupId: number | null,
): Promise<LessonAttendanceList> {
  const response = await fetch("/api/attendance/sessions", {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lessonId, lessonStart, readerGroupId }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(typeof error?.message === "string" && response.status < 500
      ? error.message : "Nie udało się otworzyć listy obecności.");
  }
  return response.json();
}

export const closeAttendanceSession = async (
  sessionId: number,
): Promise<LessonAttendanceList> => {
  const response = await fetch(`/api/attendance/sessions/${sessionId}/close`, {
    method: "POST",
    credentials: "include",
  });

  if (!response.ok) {
    throw new Error(`Failed to close attendance session: ${await getErrorText(response)}`);
  }

  return response.json();
};

export const sendAttendanceSession = async (
  sessionId: number,
): Promise<LessonAttendanceList> => {
  const response = await fetch(`/api/attendance/sessions/${sessionId}/send`, {
    method: "POST",
    credentials: "include",
  });

  if (!response.ok) {
    throw new Error(`Failed to send attendance session: ${await getErrorText(response)}`);
  }

  return response.json();
};

export const addAttendanceSessionUser = async (
  sessionId: number,
  { username, cardHex, enteredAt, lastAccess }: AddAttendanceSessionUserParams,
): Promise<LessonAttendanceStudent> => {
  const response = await fetch(`/api/attendance/sessions/${sessionId}/users`, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      username,
      card_hex: cardHex || username,
      entered_at: enteredAt || undefined,
      last_access: lastAccess || undefined,
    }),
  });

  if (!response.ok) {
    throw new Error(`Failed to add attendance user: ${await getErrorText(response)}`);
  }

  const payload = await response.json();
  return payload.user;
};

export const removeAttendanceSessionUser = async (
  sessionId: number,
  userId: number,
) => {
  const response = await fetch(`/api/attendance/sessions/${sessionId}/users/${userId}`, {
    method: "DELETE",
    credentials: "include",
  });

  if (!response.ok) {
    throw new Error(`Failed to remove attendance user: ${await getErrorText(response)}`);
  }
};
