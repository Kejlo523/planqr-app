import axios from 'axios';

/**
 * A room of the ZUT plan, e.g. `WI WI1- 308` or `WA- 124`. The building is the part before `- `
 * (`WI WI1`, or `WA` for a faculty without separate buildings), because building codes repeat across faculties.
 */
export interface PlanRoom {
    id: string;
    faculty: string;
    building: string;
    room: string;
}

const ROOM_PATTERN = /^(\S+?)(?: (.+?))?- (.+)$/;
/** The plan's room search returns at most this many matches per query. */
export const PLAN_ROOM_SEARCH_LIMIT = 15;
const CRAWL_QUERY_LIMIT = 10_000;

const normalizeSpaces = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ');

/** Splits a plan room name into its faculty, building and room. */
export function parsePlanRoom(value: string): PlanRoom | null {
    const id = normalizeSpaces(value);
    const match = ROOM_PATTERN.exec(id);
    if (!match) return null;
    const [, faculty, building, room] = match;
    return { id, faculty, building: building?.trim() ? `${faculty} ${building.trim()}` : faculty, room: room.trim() };
}

/** Case-insensitive key used to compare faculty, building and room names. */
export const planKey = (value: string) => normalizeSpaces(value).toLocaleLowerCase('pl-PL');

/** The plan lists remote classes as the room `Z- Zajęcia zdalne`; it is not a faculty with tablets. */
const isRemoteClassPlaceholder = (room: PlanRoom) =>
    room.building === 'Z' && /^zaj[eę]cia zdalne$/i.test(room.room);

export type RoomSearch = (query: string) => Promise<string[]>;

export const planRoomSearch = (scheduleUrl: string): RoomSearch => async (query) => {
    const response = await axios.get(new URL('schedule.php', scheduleUrl).href, {
        params: { kind: 'room', query }, timeout: 15_000, maxRedirects: 0,
    });
    if (!Array.isArray(response.data)) throw new Error('Unexpected plan room search response');
    return response.data.flatMap((row: unknown) => {
        const item = (row as { item?: unknown })?.item;
        return typeof item === 'string' && item.trim() ? [normalizeSpaces(item)] : [];
    });
};

/**
 * Lists every room of the plan. The search matches substrings and returns at most 15 rooms,
 * so each saturated query is extended by one character for as long as it still occurs in a known room.
 */
export async function crawlPlanRooms(search: RoomSearch, options: { pauseMs?: number } = {}) {
    const rooms = new Set<string>();
    const alphabet = new Set('abcdefghijklmnopqrstuvwxyz0123456789 -'.split(''));
    const visited = new Set<string>();
    const queue = [''];
    let queries = 0;
    while (queue.length) {
        const query = queue.shift()!;
        if (visited.has(query)) continue;
        visited.add(query);
        if (++queries > CRAWL_QUERY_LIMIT) throw new Error('Plan room crawl exceeded its query limit');
        const found = await search(query);
        for (const room of found) {
            rooms.add(room);
            for (const character of room.toLocaleLowerCase('pl-PL')) alphabet.add(character);
        }
        if (found.length < PLAN_ROOM_SEARCH_LIMIT) continue;
        const known = [...rooms].map((room) => room.toLocaleLowerCase('pl-PL'));
        for (const character of [...alphabet].sort()) {
            const next = query + character;
            if (!visited.has(next) && (query === '' || known.some((room) => room.includes(next)))) queue.push(next);
        }
        if (options.pauseMs) await new Promise((resolve) => setTimeout(resolve, options.pauseMs));
    }
    const parsed = [...rooms].flatMap((room) => parsePlanRoom(room) ?? []).filter((room) => !isRemoteClassPlaceholder(room));
    return { rooms: parsed.sort((a, b) => a.id.localeCompare(b.id, 'pl-PL', { numeric: true })), queries };
}

export interface PlanStructure {
    faculties: { code: string; buildings: { code: string; rooms: string[] }[] }[];
}

/** Groups rooms by faculty and building for the admin panel and the API. */
export function planStructure(rooms: PlanRoom[]): PlanStructure {
    const faculties = new Map<string, Map<string, string[]>>();
    for (const room of rooms) {
        const buildings = faculties.get(room.faculty) ?? new Map<string, string[]>();
        faculties.set(room.faculty, buildings);
        const list = buildings.get(room.building) ?? [];
        buildings.set(room.building, list);
        list.push(room.id);
    }
    const sort = (a: string, b: string) => a.localeCompare(b, 'pl-PL', { numeric: true });
    return {
        faculties: [...faculties].sort(([a], [b]) => sort(a, b)).map(([code, buildings]) => ({
            code,
            buildings: [...buildings].sort(([a], [b]) => sort(a, b))
                .map(([building, list]) => ({ code: building, rooms: list.sort(sort) })),
        })),
    };
}
