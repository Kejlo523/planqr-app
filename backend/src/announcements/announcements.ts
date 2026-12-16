import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { parsePlanRoom, planKey, type PlanRoom } from './planRooms';

export const ANNOUNCEMENT_SCOPES = ['university', 'faculty', 'building', 'room'] as const;
export type AnnouncementScope = typeof ANNOUNCEMENT_SCOPES[number];

/** Named colours accepted by the API in addition to `#rrggbb`. */
export const ANNOUNCEMENT_COLORS: Record<string, string> = {
    red: '#c62828', orange: '#ef6c00', yellow: '#f9a825', green: '#2e7d32',
    blue: '#1565c0', purple: '#6a1b9a', gray: '#455a64', black: '#111111',
};

const text = (max: number) => z.string().transform((value) => value.trim()).pipe(z.string().max(max));
const date = z.preprocess((value) => value === '' || value === null ? undefined : value, z.string().datetime({ offset: true }).optional());

const targetList = z.preprocess(
    (value) => typeof value === 'string' ? value.split(',') : value ?? [],
    z.array(z.string().transform((value) => value.trim().replace(/\s+/g, ' ')).pipe(z.string().min(1).max(80))).max(200),
);

export const announcementInput = z.object({
    title: text(120).pipe(z.string().min(1, 'Napis jest wymagany')),
    body: text(2000).optional().default(''),
    color: z.preprocess(
        (value) => typeof value === 'string' ? value.trim().toLowerCase() : value,
        z.string().refine((value) => /^#[0-9a-f]{6}$/.test(value) || value in ANNOUNCEMENT_COLORS,
            'Kolor musi mieć postać #rrggbb albo nazwę: ' + Object.keys(ANNOUNCEMENT_COLORS).join(', ')),
    ).transform((value) => ANNOUNCEMENT_COLORS[value] ?? value).default('#1565c0'),
    priority: z.coerce.number().int().min(1).max(10).default(5),
    scope: z.enum(ANNOUNCEMENT_SCOPES),
    targets: targetList,
    startsAt: date,
    endsAt: date,
}).superRefine((value, context) => {
    if (value.scope === 'university' && value.targets.length) {
        context.addIssue({ code: 'custom', path: ['targets'], message: 'Komunikat dla całej uczelni nie ma celów' });
    }
    if (value.scope !== 'university' && !value.targets.length) {
        context.addIssue({ code: 'custom', path: ['targets'], message: 'Podaj co najmniej jeden cel' });
    }
    if (value.startsAt && value.endsAt && Date.parse(value.endsAt) <= Date.parse(value.startsAt)) {
        context.addIssue({ code: 'custom', path: ['endsAt'], message: 'Koniec musi być po początku' });
    }
});
export type AnnouncementInput = z.infer<typeof announcementInput>;

export interface AnnouncementTarget {
    scope: string;
    targets: string[];
}

/** Returns the targets that are not a faculty, building or room of the given plan rooms. */
export function unknownTargets(input: AnnouncementTarget, rooms: PlanRoom[]) {
    const known = new Set(rooms.map((room) => planKey(
        input.scope === 'faculty' ? room.faculty : input.scope === 'building' ? room.building : room.id,
    )));
    return input.scope === 'university' ? [] : input.targets.filter((target) => !known.has(planKey(target)));
}

/** Uses the plan's spelling of each target, so `wi wi1` is stored as `WI WI1`. */
export function canonicalTargets(input: AnnouncementTarget, rooms: PlanRoom[]) {
    const names = new Map<string, string>();
    for (const room of rooms) {
        const name = input.scope === 'faculty' ? room.faculty : input.scope === 'building' ? room.building : room.id;
        names.set(planKey(name), name);
    }
    return [...new Set(input.targets.map((target) => names.get(planKey(target)) ?? target))];
}

/** Whether an announcement is meant for a tablet in the given room (its `deviceClassroom`). */
export function announcementTargetsRoom(announcement: AnnouncementTarget, roomName: string | null | undefined) {
    if (announcement.scope === 'university') return true;
    const room = roomName ? parsePlanRoom(roomName) : null;
    if (!room) return false;
    const value = planKey(announcement.scope === 'faculty' ? room.faculty
        : announcement.scope === 'building' ? room.building : room.id);
    return announcement.targets.some((target) => planKey(target) === value);
}

export interface TimedAnnouncement {
    id: string;
    priority: number;
    createdAt: Date;
    startsAt: Date;
    endsAt: Date | null;
    cancelledAt: Date | null;
}

export const isAnnouncementActive = (announcement: TimedAnnouncement, at = new Date()) =>
    !announcement.cancelledAt && +announcement.startsAt <= +at && (!announcement.endsAt || +at < +announcement.endsAt);

/** Highest priority first, then the newest. */
export const byAnnouncementPriority = (a: TimedAnnouncement, b: TimedAnnouncement) =>
    b.priority - a.priority || +b.createdAt - +a.createdAt || a.id.localeCompare(b.id);

/** Normalizes an IPv4-mapped IPv6 address such as `::ffff:10.0.0.5` to `10.0.0.5`. */
export function normalizeIp(value: string | null | undefined) {
    const address = (value ?? '').trim().replace(/^\[|\]$/g, '');
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    return mapped ? mapped[1] : address;
}

/** Validates an allowed source: a single IP address or a CIDR range. */
export function parseAllowedAddress(value: string): { address: string; prefix: number | null } | null {
    const [rawAddress, rawPrefix, extra] = value.trim().split('/');
    if (extra !== undefined) return null;
    const address = normalizeIp(rawAddress);
    const family = isIP(address);
    if (!family) return null;
    if (rawPrefix === undefined) return { address, prefix: null };
    if (!/^\d{1,3}$/.test(rawPrefix)) return null;
    const prefix = Number(rawPrefix);
    return prefix <= (family === 4 ? 32 : 128) ? { address, prefix } : null;
}

/** Checks a client address against allowed addresses and ranges. */
export function isAddressAllowed(clientIp: string, allowed: string[]) {
    const ip = normalizeIp(clientIp);
    const family = isIP(ip);
    if (!family) return false;
    const list = new BlockList();
    for (const entry of allowed) {
        const parsed = parseAllowedAddress(entry);
        if (!parsed) continue;
        const type = isIP(parsed.address) === 4 ? 'ipv4' : 'ipv6';
        if (parsed.prefix === null) list.addAddress(parsed.address, type);
        else list.addSubnet(parsed.address, parsed.prefix, type);
    }
    return list.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}
