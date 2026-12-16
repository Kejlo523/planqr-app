import { useCallback, useEffect, useState } from 'react';

export interface TabletAnnouncement {
  id: string;
  title: string;
  body: string;
  color: string;
  priority: number;
  startsAt: string;
  endsAt: string | null;
}

const REFRESH_MS = 30_000;
const TICK_MS = 5_000;

const isShown = (announcement: TabletAnnouncement, now: number) =>
  Date.parse(announcement.startsAt) <= now && (!announcement.endsAt || now < Date.parse(announcement.endsAt));

/**
 * Text announcements for the tablet's room, highest priority first. They are read every 30 seconds
 * and right away when the server announces a change; ended announcements disappear without waiting.
 */
export function useTabletAnnouncements(room: string) {
  const [announcements, setAnnouncements] = useState<TabletAnnouncement[]>([]);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    if (!room) return;
    try {
      const response = await fetch(`/api/announcements/display?room=${encodeURIComponent(room)}`, { cache: 'no-store' });
      if (!response.ok) return;
      const data: unknown = await response.json();
      if (Array.isArray(data)) setAnnouncements(data as TabletAnnouncement[]);
    } catch {
      // Keep the last announcements while the network is unavailable.
    }
  }, [room]);

  useEffect(() => {
    if (!room) {
      setAnnouncements([]);
      return;
    }
    void refresh();
    const refreshTimer = window.setInterval(() => void refresh(), REFRESH_MS);
    const tickTimer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      window.clearInterval(refreshTimer);
      window.clearInterval(tickTimer);
    };
  }, [refresh, room]);

  return { announcement: announcements.find((item) => isShown(item, now)) ?? null, refresh };
}

/** Dark or light text, whichever reads better on the announcement colour. */
export const announcementTextColor = (background: string) => {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(background);
  if (!match) return '#ffffff';
  const [r, g, b] = match.slice(1).map((part) => {
    const channel = parseInt(part, 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#111111' : '#ffffff';
};
