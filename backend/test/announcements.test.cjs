const assert = require('node:assert/strict');
const test = require('node:test');
const {
    announcementInput, announcementTargetsRoom, byAnnouncementPriority, canonicalTargets, isAddressAllowed,
    isAnnouncementActive, parseAllowedAddress, unknownTargets,
} = require('../dist/announcements/announcements');
const { crawlPlanRooms, parsePlanRoom, planStructure, PLAN_ROOM_SEARCH_LIMIT } = require('../dist/announcements/planRooms');

test('plan room names split into faculty, building and room', () => {
    assert.deepEqual(parsePlanRoom(' WI  WI1- 308 '), { id: 'WI WI1- 308', faculty: 'WI', building: 'WI WI1', room: '308' });
    assert.deepEqual(parsePlanRoom('WA- 124'), { id: 'WA- 124', faculty: 'WA', building: 'WA', room: '124' });
    assert.deepEqual(parsePlanRoom('WIMiM WM- Zajęcia zdalne'),
        { id: 'WIMiM WM- Zajęcia zdalne', faculty: 'WIMiM', building: 'WIMiM WM', room: 'Zajęcia zdalne' });
    assert.equal(parsePlanRoom('Bez sali'), null);
});

test('the plan crawl lists every room although each search returns at most 15 matches', async () => {
    const all = [
        ...Array.from({ length: 40 }, (_, index) => 'WI WI1- ' + (100 + index)),
        ...Array.from({ length: 20 }, (_, index) => 'WI WI2- ' + (10 + index)),
        ...Array.from({ length: 18 }, (_, index) => 'WA- ' + (200 + index)),
        'IiJM HS- WF', 'SWFiS HS- 1',
    ];
    const queries = [];
    const search = async (query) => {
        queries.push(query);
        return all.filter((room) => room.toLowerCase().includes(query.toLowerCase())).slice(0, PLAN_ROOM_SEARCH_LIMIT);
    };
    const { rooms } = await crawlPlanRooms(search);
    assert.deepEqual(rooms.map(({ id }) => id).sort(), [...all].sort());
    assert.equal(new Set(queries).size, queries.length);
    const structure = planStructure(rooms);
    assert.deepEqual(structure.faculties.map(({ code }) => code), ['IiJM', 'SWFiS', 'WA', 'WI']);
    assert.deepEqual(structure.faculties.find(({ code }) => code === 'WI').buildings.map(({ code, rooms }) => [code, rooms.length]),
        [['WI WI1', 40], ['WI WI2', 20]]);
});

test('announcement input applies defaults, colour names and target rules', () => {
    const parsed = announcementInput.parse({ title: '  Ewakuacja ', scope: 'building', targets: 'WI WI1, WI  WI2', color: 'RED' });
    assert.equal(parsed.title, 'Ewakuacja');
    assert.equal(parsed.body, '');
    assert.equal(parsed.color, '#c62828');
    assert.equal(parsed.priority, 5);
    assert.deepEqual(parsed.targets, ['WI WI1', 'WI WI2']);
    assert.equal(announcementInput.parse({ title: 'x', scope: 'university', priority: '10', color: '#00AA11' }).color, '#00aa11');
    for (const invalid of [
        { title: '', scope: 'university' },
        { title: 'x', scope: 'university', targets: ['WI'] },
        { title: 'x', scope: 'faculty' },
        { title: 'x', scope: 'room', targets: ['WI WI1- 308'], priority: 11 },
        { title: 'x', scope: 'university', color: 'pink' },
        { title: 'x', scope: 'planet' },
        { title: 'x', scope: 'university', startsAt: '2026-12-16T10:00:00+01:00', endsAt: '2026-12-16T09:00:00+01:00' },
    ]) {
        assert.equal(announcementInput.safeParse(invalid).success, false, JSON.stringify(invalid));
    }
});

test('targets are checked against the plan and stored in its spelling', () => {
    const rooms = ['WI WI1- 308', 'WI WI2- 126', 'WA- 124'].map(parsePlanRoom);
    assert.deepEqual(unknownTargets({ scope: 'faculty', targets: ['wi', 'WX'] }, rooms), ['WX']);
    assert.deepEqual(unknownTargets({ scope: 'building', targets: ['wi wi1', 'WA', 'WI1'] }, rooms), ['WI1']);
    assert.deepEqual(unknownTargets({ scope: 'room', targets: ['wi wi1- 308', 'WI WI1- 309'] }, rooms), ['WI WI1- 309']);
    assert.deepEqual(unknownTargets({ scope: 'university', targets: [] }, rooms), []);
    assert.deepEqual(canonicalTargets({ scope: 'building', targets: ['wi wi1', 'WI WI1', 'wa'] }, rooms), ['WI WI1', 'WA']);
});

test('announcements reach tablets of the whole university, a faculty, a building or a room', () => {
    const room = 'WI WI1- 308';
    assert.equal(announcementTargetsRoom({ scope: 'university', targets: [] }, room), true);
    assert.equal(announcementTargetsRoom({ scope: 'university', targets: [] }, null), true);
    assert.equal(announcementTargetsRoom({ scope: 'faculty', targets: ['WE', 'wi'] }, room), true);
    assert.equal(announcementTargetsRoom({ scope: 'faculty', targets: ['WE'] }, room), false);
    assert.equal(announcementTargetsRoom({ scope: 'building', targets: ['WI WI1'] }, room), true);
    assert.equal(announcementTargetsRoom({ scope: 'building', targets: ['WI WI2'] }, room), false);
    assert.equal(announcementTargetsRoom({ scope: 'building', targets: ['WA'] }, 'WA- 124'), true);
    assert.equal(announcementTargetsRoom({ scope: 'room', targets: ['WI WI1- 308'] }, 'WI WI1-  308'), true);
    assert.equal(announcementTargetsRoom({ scope: 'room', targets: ['WI WI1- 308'] }, ' wi wi1- 308'), true);
    assert.equal(announcementTargetsRoom({ scope: 'faculty', targets: ['WI'] }, 'nieznana'), false);
});

test('active announcements are ordered by priority, then the newest', () => {
    const at = new Date('2026-12-16T12:00:00Z');
    const item = (id, priority, createdAt, extra = {}) => ({
        id, priority, createdAt: new Date(createdAt), startsAt: new Date('2026-12-16T11:00:00Z'), endsAt: null, cancelledAt: null, ...extra,
    });
    const items = [
        item('old-high', 8, '2026-12-16T09:00:00Z'),
        item('new-low', 3, '2026-12-16T11:30:00Z'),
        item('new-high', 8, '2026-12-16T10:00:00Z'),
    ];
    assert.deepEqual(items.sort(byAnnouncementPriority).map(({ id }) => id), ['new-high', 'old-high', 'new-low']);
    assert.equal(isAnnouncementActive(item('a', 1, at, { startsAt: new Date('2026-12-16T12:00:01Z') }), at), false);
    assert.equal(isAnnouncementActive(item('a', 1, at, { endsAt: at }), at), false);
    assert.equal(isAnnouncementActive(item('a', 1, at, { cancelledAt: at }), at), false);
    assert.equal(isAnnouncementActive(item('a', 1, at), at), true);
});

test('only allowed addresses and ranges may use the API', () => {
    assert.deepEqual(parseAllowedAddress(' 10.0.0.0/24 '), { address: '10.0.0.0', prefix: 24 });
    assert.deepEqual(parseAllowedAddress('::ffff:192.168.1.5'), { address: '192.168.1.5', prefix: null });
    for (const invalid of ['10.0.0.0/33', '10.0.0.256', 'host.example', '10.0.0.0/24/1', 'fe80::/129', '']) {
        assert.equal(parseAllowedAddress(invalid), null, invalid);
    }
    const allowed = ['10.0.0.0/24', '192.168.5.7', '2001:db8::/32'];
    assert.equal(isAddressAllowed('10.0.0.200', allowed), true);
    assert.equal(isAddressAllowed('::ffff:10.0.0.9', allowed), true);
    assert.equal(isAddressAllowed('10.0.1.1', allowed), false);
    assert.equal(isAddressAllowed('192.168.5.7', allowed), true);
    assert.equal(isAddressAllowed('192.168.5.8', allowed), false);
    assert.equal(isAddressAllowed('2001:db8:1::5', allowed), true);
    assert.equal(isAddressAllowed('unknown', allowed), false);
    assert.equal(isAddressAllowed('10.0.0.1', []), false);
});

test('the plan crawl leaves out the remote classes placeholder', async () => {
    const all = ['Z- Zajęcia zdalne', 'Z- Zajecia zdalne', 'WI WI1- 308', 'WIMiM WM- Zajęcia zdalne'];
    const search = async (query) => all.filter((room) => room.toLowerCase().includes(query.toLowerCase()));
    const { rooms } = await crawlPlanRooms(search);
    assert.deepEqual(rooms.map(({ id }) => id), ['WI WI1- 308', 'WIMiM WM- Zajęcia zdalne']);
});
