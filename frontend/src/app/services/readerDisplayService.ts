export type DisplayReader = { id: string; label: string; groupId: number | null; direction: "ENTRY" | "EXIT" | null };

export type ReaderDisplay = {
  id: number;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
  online: boolean;
  readers: DisplayReader[];
};

export type ReaderDisplayMessage = {
  id: string;
  readerId: string;
  tone: "success" | "info" | "warning";
  greeting: string;
  text: string;
  occurredAt: string;
};

export type ReaderDisplayInput = { name: string; readerIds: string[] };

const api = "/api/kantech/displays";

async function request<T>(url: string, options?: RequestInit, fallback = "Nie udało się wykonać operacji na wyświetlaczach."): Promise<T> {
  const response = await fetch(url, { cache: "no-store", credentials: "include", ...options });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.message || fallback);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

export const listReaderDisplays = (signal?: AbortSignal) =>
  request<{ displays: ReaderDisplay[] }>(api, { signal }, "Nie udało się pobrać wyświetlaczy.");

export const listDisplayReaders = (signal?: AbortSignal) =>
  request<{ readers: DisplayReader[] }>("/api/kantech/readers", { signal }, "Nie udało się pobrać czytników.");

export const createReaderDisplay = (input: ReaderDisplayInput) =>
  request<{ display: ReaderDisplay; token: string }>(api, json("POST", input));

export const updateReaderDisplay = (id: number, input: ReaderDisplayInput) =>
  request<{ display: ReaderDisplay }>(`${api}/${id}`, json("PATCH", input));

export const rotateReaderDisplayToken = (id: number) =>
  request<{ display: ReaderDisplay; token: string }>(`${api}/${id}/token`, { method: "POST" });

export const deleteReaderDisplay = (id: number) => request<void>(`${api}/${id}`, { method: "DELETE" });

export const readReaderDisplayFeed = (id: number, signal?: AbortSignal) =>
  request<{ serverTime: string; warning?: string | null; messages: ReaderDisplayMessage[] }>(`${api}/${id}/feed`, { signal },
    "Nie udało się pobrać komunikatów.");
