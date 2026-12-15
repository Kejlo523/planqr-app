const assert = require('node:assert/strict');
const test = require('node:test');
const { displayMessage, firstName, isSameRoom, nextLesson } = require('../dist/attendance/displayMessages');

const at = new Date('2026-12-15T09:05:00Z');
const scan = (overrides = {}) => ({
    id: 'scan-1', readerId: '49701', outcome: 'no_session', login: 's123456', album: '123456',
    isLecturer: false, scheduleId: null, buildingId: 'WI1', roomNumber: '215', roomLabel: 'WI1 215', occurredAt: at,
    attendanceCutoffMinutes: 30, ...overrides,
});
const lesson = (overrides = {}) => ({
    key: 'k1', id: '1', title: 'Programowanie', room: 'WI2- 301',
    start: '2026-12-15T09:15:00Z', end: '2026-12-15T10:45:00Z', ...overrides,
});

test('tells a student without a list where their lesson is', () => {
    const message = displayMessage(scan(), { givenName: 'Jan', lessons: [lesson()] });
    assert.deepEqual(message, {
        id: 'scan-1', readerId: '49701', tone: 'info', greeting: 'Cześć, Jan',
        text: 'masz zajęcia w WI2- 301 · Programowanie (10:15)', occurredAt: at.toISOString(),
    });
    for (const outcome of ['no_match', 'ambiguous_lesson']) {
        assert.equal(displayMessage(scan({ outcome }), { givenName: 'Jan', lessons: [lesson()] }).text,
            'masz zajęcia w WI2- 301 · Programowanie (10:15)');
    }
});

test('says the lecturer has not opened the list when the lesson is in this room', () => {
    const message = displayMessage(scan(), { givenName: 'Jan', lessons: [lesson({ room: 'WI1- 215' })] });
    assert.equal(message.text, 'prowadzący nie otworzył jeszcze listy · Programowanie');
    assert.equal(message.tone, 'info');
});

test('reports no lessons and a schedule that cannot be read', () => {
    assert.equal(displayMessage(scan(), { givenName: 'Jan', lessons: [] }).text, 'nie masz teraz zajęć');
    assert.equal(displayMessage(scan(), { givenName: 'Jan' }).text, 'nie masz teraz zajęć');
    const ended = lesson({ start: '2026-12-15T07:30:00Z', end: '2026-12-15T09:00:00Z' });
    assert.equal(displayMessage(scan(), { givenName: 'Jan', lessons: [ended] }).text, 'nie masz teraz zajęć');
    assert.equal(displayMessage(scan(), { givenName: 'Jan', lessons: null }).text, 'brak otwartej listy w tej sali');
});

test('confirms saved attendance with the list title', () => {
    assert.equal(displayMessage(scan({ outcome: 'recorded' }), { givenName: 'Jan', sessionTitle: 'Bazy danych' }).text,
        'obecność zapisana · Bazy danych');
    assert.equal(displayMessage(scan({ outcome: 'recorded' }), { givenName: 'Jan' }).text, 'obecność zapisana');
    assert.equal(displayMessage(scan({ outcome: 'repeat_tap' }), { givenName: 'Jan' }).text, 'obecność już zapisana');
});

test('shows lecturer list changes', () => {
    const lecturer = (outcome) => scan({ outcome, isLecturer: true, scheduleId: 'teacher', album: null });
    assert.equal(displayMessage(lecturer('opened'), { givenName: 'Anna', sessionTitle: 'Bazy danych' }).text,
        'lista obecności otwarta · Bazy danych');
    assert.equal(displayMessage(lecturer('closed'), { givenName: 'Anna' }).text, 'lista obecności zamknięta');
    assert.equal(displayMessage(lecturer('choose_lesson'), {}).text, 'wybierz zajęcia w aplikacji PlanQR');
    assert.equal(displayMessage(lecturer('attendance_cutoff'), {}).tone, 'warning');
    assert.match(displayMessage(lecturer('attendance_cutoff'), {}).text, /30 minut przed końcem zajęć/);
    assert.equal(displayMessage(scan({ outcome: 'opened', isLecturer: null, scheduleId: 'teacher' }), {}).text,
        'lista obecności otwarta');
});

test('waits for pending scans and ignores outcomes that are not shown', () => {
    for (const outcome of ['received', 'pending', 'exit_ignored', 'wrong_entry_reader', 'observed']) {
        assert.equal(displayMessage(scan({ outcome }), { givenName: 'Jan', lessons: [lesson()] }), null);
    }
});

test('greets with the directory first name only', () => {
    assert.equal(firstName('Jan Maria'), 'Jan');
    assert.equal(firstName(null), '');
    assert.equal(displayMessage(scan({ outcome: 'repeat_tap' }), {}).greeting, 'Cześć');
});

test('matches rooms regardless of spacing and punctuation', () => {
    const reader = { buildingId: 'WI1', roomNumber: '215', roomLabel: 'Czytnik 1' };
    assert.equal(isSameRoom('WI1- 215', reader), true);
    assert.equal(isSameRoom('wi1 215', reader), true);
    assert.equal(isSameRoom('WI1- 216', reader), false);
    assert.equal(isSameRoom(undefined, reader), false);
});

test('matches an RCP group by its name because group readers have no room', () => {
    const group = { buildingId: '', roomNumber: '', roomLabel: 'WI1 215' };
    assert.equal(isSameRoom('WI1- 215', group), true);
    assert.equal(isSameRoom('WI1- 216', group), false);
    assert.equal(isSameRoom('', { buildingId: '', roomNumber: '', roomLabel: '' }), false);
    const message = displayMessage(scan({ buildingId: '', roomNumber: '', roomLabel: 'WI1 215' }),
        { givenName: 'Jan', lessons: [lesson({ room: 'WI1- 215' })] });
    assert.equal(message.text, 'prowadzący nie otworzył jeszcze listy · Programowanie');
});

test('picks the earliest lesson that has not ended', () => {
    const later = lesson({ key: 'k2', title: 'Sieci', start: '2026-12-15T11:00:00Z', end: '2026-12-15T12:30:00Z' });
    assert.equal(nextLesson([later, lesson()], at).title, 'Programowanie');
});
