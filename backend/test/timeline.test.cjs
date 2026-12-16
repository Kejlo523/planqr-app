const assert = require('node:assert/strict');
const test = require('node:test');
const { createServer } = require('node:http');
const {
    ATTENDANCE_RULES_VERSION, MANUAL_ATTENDANCE_OPEN, MANUAL_ATTENDANCE_CLOSE,
    buildTimeline, isLessonOpenableAt, openableLessons, sameLesson,
} = require('../dist/attendance/timeline');
const { parseReaderSnapshot, parseSmartServiceDoors, parseSmartServiceDoorState, SmartService } = require('../dist/attendance/smartService');
const { parseCampusTime } = require('../dist/attendance/scheduleTime');
const { cardAliasKeys, normalizeCardAlias, normalizeCardLogin } = require('../dist/attendance/cardAlias');
const { attendanceIdentity } = require('../dist/attendance/identity');
const { groupInventoryByDevice } = require('../dist/attendance/inventory');

const start = '2026-11-18T10:00:00.000Z';
const end = '2026-11-18T11:00:00.000Z';
const lesson = { key: 'first', id: '42', title: 'Test', start, end };
const scan = (id, time, login, candidates = [], selectedKey = null) => ({
    id, readerId: '49919', roomKey: 'test-201', roomLabel: '201', alias: login, login, name: login,
    album: null, scheduleId: login === 'lecturer' ? '123' : null,
    occurredAt: new Date(time), candidates, selectedKey, resolution: candidates.length ? 'matched' : 'no_match',
});
const time = (value) => '2026-11-18T' + value + '.000Z';

test('campus card email aliases keep explicit bindings and resolve to known login forms', () => {
    assert.deepEqual(cardAliasKeys(' TestLecturer@wi.zut.edu.pl '), ['TESTLECTURER@WI.ZUT.EDU.PL', 'TESTLECTURER']);
    assert.equal(normalizeCardLogin(' Dnowak@ZUT.edu.pl '), 'dnowak');
    assert.equal(attendanceIdentity('S054321@zut.edu.pl')?.album, '054321');
    assert.equal(attendanceIdentity('testlecturer@other.example'), null);
    assert.equal(attendanceIdentity('testlecturer@fakezut.edu.pl'), null);
});

test('a mapped campus student login takes precedence over a stale saved album', () => {
    const identity = attendanceIdentity('WISYNC_25', {
        login: 's012345', album: '987654', name: 'Etykieta testowa', scheduleId: null,
    });
    assert.equal(identity.login, 's012345');
    assert.equal(identity.album, '012345');
});

test('ZUT cards with a z prefix use the same student identity as s cards', () => {
    const card = attendanceIdentity(' Z012345@WI.ZUT.EDU.PL ');
    assert.equal(card.alias, 'z012345');
    assert.equal(card.login, attendanceIdentity('s012345').login);
    assert.equal(card.album, '012345');
    assert.equal(card.isLecturer, false);
    assert.equal(attendanceIdentity('z012345@example.com'), null);
    assert.equal(attendanceIdentity('012345'), null);
});

test('opens at the configured 15 minute boundary, closes once and retains the first participant tap', () => {
    const result = buildTimeline([
        scan('early', time('09:44:59'), 'lecturer', [lesson]),
        scan('open', time('09:45:00'), 'lecturer', [lesson]),
        scan('one', time('09:45:10'), 'guest'),
        scan('two', time('09:45:15'), 'guest'),
        scan('close', time('09:46:00'), 'lecturer', [lesson]),
        scan('extra', time('09:46:10'), 'lecturer', [lesson]),
        scan('late-outside', time('09:46:15'), 'outsider'),
    ], new Map());
    assert.equal(result.sessions.size, 1);
    const session = [...result.sessions.values()][0];
    assert.equal(session.closesAt.toISOString(), time('09:46:00'));
    assert.equal(session.members.get('guest').firstAt.toISOString(), time('09:45:10'));
    assert.equal(session.members.get('guest').count, 2);
    assert.equal(result.outcomes.get('early'), 'no_match');
    assert.equal(result.outcomes.get('extra'), 'already_closed');
    assert.equal(result.outcomes.get('late-outside'), 'no_session');
});

test('uses the configured opening window and includes both lessons when their windows overlap', () => {
    const previous = { ...lesson, key: 'previous', start: time('10:00:00'), end: time('11:30:00') };
    const next = { ...lesson, key: 'next', id: '43', start: time('11:00:00'), end: time('12:30:00') };
    assert.equal(isLessonOpenableAt(next, new Date(time('10:44:59')), 15), false);
    assert.equal(isLessonOpenableAt(next, new Date(time('10:45:00')), 15), true);
    assert.equal(isLessonOpenableAt(next, new Date(time('10:30:00')), 30), true);
    assert.equal(isLessonOpenableAt(next, new Date(time('10:29:59')), 30), false);
    assert.deepEqual(openableLessons([previous, next], new Date(time('10:45:00')), 15).map(({ key }) => key),
        ['previous', 'next']);

    const overlapping = scan('overlap', time('10:45:00'), 'lecturer', [previous, next]);
    overlapping.rulesVersion = ATTENDANCE_RULES_VERSION;
    overlapping.attendanceCutoffMinutes = 15;
    overlapping.attendanceOpenMinutes = 30;
    const pending = buildTimeline([overlapping], new Map());
    assert.equal(pending.outcomes.get('overlap'), 'choose_lesson');

    const selected = buildTimeline([{ ...overlapping, id: 'selected', selectedKey: 'next' }], new Map());
    assert.equal([...selected.sessions.values()][0].lesson.key, 'next');
});

test('does not add a different lecturer to an active attendance list in the same room', () => {
    const otherLesson = { ...lesson, key: 'other', id: '43' };
    const owner = { ...scan('owner', start, 'lecturer', [lesson]), rulesVersion: ATTENDANCE_RULES_VERSION };
    const otherLecturer = { ...scan('other-lecturer', time('10:00:10'), 'lecturer-two', [otherLesson]),
        scheduleId: '456', rulesVersion: ATTENDANCE_RULES_VERSION };
    const { sessions, outcomes } = buildTimeline([owner, otherLecturer], new Map());
    assert.equal(sessions.size, 1);
    assert.equal(outcomes.get('other-lecturer'), 'room_in_use');
    assert.equal([...sessions.values()][0].members.has('lecturer-two'), false);
});

test('asks the same lecturer to choose between an active class and the next openable class', () => {
    const previous = { ...lesson, key: 'previous', start: time('10:00:00'), end: time('11:30:00') };
    const next = { ...lesson, key: 'next', id: '43', start: time('11:00:00'), end: time('12:30:00') };
    const first = { ...scan('first', time('10:00:00'), 'lecturer', [previous]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const second = { ...scan('second', time('10:45:00'), 'lecturer', [previous, next]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const pending = buildTimeline([first, second], new Map());
    assert.equal(pending.outcomes.get('second'), 'choose_lesson');
    assert.equal([...pending.sessions.values()][0].lesson.key, 'previous');

    const selectedNext = buildTimeline([first, { ...second, selectedKey: 'next' }], new Map());
    assert.equal(selectedNext.outcomes.get('second'), 'room_in_use');
    assert.equal(selectedNext.sessions.size, 1);
});

test('buffers student taps after a competing lesson attempt and preserves earlier valid attendance', () => {
    const previous = { ...lesson, key: 'previous', start: time('10:00:00'), end: time('11:30:00') };
    const next = { ...lesson, key: 'next', id: '43', start: time('11:00:00'), end: time('12:30:00') };
    const opener = { ...scan('first', time('10:00:00'), 'lecturer', [previous]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const priorStudent = scan('prior-student', time('10:44:59'), 'student-before-conflict');
    const competingOpen = { ...scan('second', time('10:45:00'), 'lecturer', [previous, next]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const uncertainStudent = scan('uncertain-student', time('10:45:01'), 'student-during-conflict');
    const { sessions, outcomes } = buildTimeline([opener, priorStudent, competingOpen, uncertainStudent], new Map());
    const previousSession = [...sessions.values()][0];
    assert.equal(outcomes.get('second'), 'choose_lesson');
    assert.equal(outcomes.get('prior-student'), 'recorded');
    assert.equal(outcomes.get('uncertain-student'), 'ambiguous_lesson');
    assert.equal(previousSession.members.has('student-before-conflict'), true);
    assert.equal(previousSession.members.has('student-during-conflict'), false);
});

test('buffers students when another lecturer requests an overlapping lesson in the same room', () => {
    const previous = { ...lesson, key: 'previous', start: time('10:00:00'), end: time('11:30:00') };
    const next = { ...lesson, key: 'next', id: '43', start: time('11:00:00'), end: time('12:30:00') };
    const opener = { ...scan('first', time('10:00:00'), 'lecturer', [previous]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const otherLecturer = { ...scan('other-lecturer', time('10:45:00'), 'lecturer-two', [next]),
        scheduleId: '456', rulesVersion: ATTENDANCE_RULES_VERSION, attendanceOpenMinutes: 30 };
    const student = scan('student', time('10:45:01'), 'student');
    const { sessions, outcomes } = buildTimeline([opener, otherLecturer, student], new Map());
    assert.equal(outcomes.get('other-lecturer'), 'room_in_use');
    assert.equal(outcomes.get('student'), 'ambiguous_lesson');
    assert.equal([...sessions.values()][0].members.has('student'), false);
});

test('student timetable detects the next lesson before another lecturer tries to open it', () => {
    const previous = { ...lesson, key: 'previous', start: time('10:00:00'), end: time('11:30:00'),
        room: 'WI WI2-201', teacherScheduleId: '123', group: 'A' };
    const next = { ...lesson, key: 'next', id: '43', start: time('11:00:00'), end: time('12:30:00'),
        room: 'WI WI2-201', teacherScheduleId: '123', group: 'B' };
    const opener = { ...scan('first', time('10:00:00'), 'lecturer', [previous]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const previousAttendee = { ...scan('previous-attendee', time('10:45:01'), 's123456', [previous]),
        album: '123456', resolution: 'matched', rulesVersion: ATTENDANCE_RULES_VERSION,
        attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const nextAttendee = { ...scan('next-attendee', time('10:45:02'), 's654321', [next]),
        album: '654321', resolution: 'matched', rulesVersion: ATTENDANCE_RULES_VERSION,
        attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const { sessions, outcomes } = buildTimeline([opener, previousAttendee, nextAttendee], new Map());
    const previousSession = [...sessions.values()][0];
    assert.equal(outcomes.get('previous-attendee'), 'recorded');
    assert.equal(outcomes.get('next-attendee'), 'ambiguous_lesson');
    assert.equal(previousSession.members.has('s123456'), true);
    assert.equal(previousSession.members.has('s654321'), false);
    assert.equal(sameLesson(previous, { ...previous, id: 'other', key: 'other' }), true);
    assert.equal(sameLesson(previous, next), false);
});

test('keeps an enrolled student unresolved while their timetable request is pending', () => {
    const opener = { ...scan('first', time('10:00:00'), 'lecturer', [lesson]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15 };
    const student = { ...scan('student', time('10:00:10'), 's123456'), album: '123456', resolution: 'pending' };
    const { sessions, outcomes } = buildTimeline([opener, student], new Map());
    assert.equal(outcomes.get('student'), 'pending');
    assert.equal([...sessions.values()][0].members.has('s123456'), false);
});

test('a student timetable cannot open a list and older saved taps still project', () => {
    const opener = { ...scan('first', start, 'lecturer', [lesson]), rulesVersion: ATTENDANCE_RULES_VERSION };
    const student = { ...scan('student', time('10:00:10'), 's123456', [lesson]), album: '123456' };
    const unopened = buildTimeline([student], new Map());
    assert.equal(unopened.outcomes.get('student'), 'no_session');
    assert.equal(unopened.sessions.size, 0);

    const legacy = { ...student, candidates: [], resolution: 'none' };
    const reopened = buildTimeline([opener, legacy], new Map());
    assert.equal(reopened.outcomes.get('student'), 'recorded');
    assert.equal([...reopened.sessions.values()][0].members.has('s123456'), true);
});

test('temporarily buffers students while a lecturer scan is unresolved and releases them if no conflict exists', () => {
    const previous = { ...lesson, key: 'previous', start: time('10:00:00'), end: time('11:30:00') };
    const opener = { ...scan('first', time('10:00:00'), 'lecturer', [previous]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15 };
    const unresolved = { ...scan('second', time('10:45:00'), 'lecturer', []), resolution: 'pending',
        rulesVersion: ATTENDANCE_RULES_VERSION };
    const student = scan('student', time('10:45:01'), 'student');
    const held = buildTimeline([opener, unresolved, student], new Map());
    assert.equal(held.outcomes.get('student'), 'ambiguous_lesson');

    const resolvedWithoutConflict = buildTimeline([
        opener, { ...unresolved, resolution: 'no_match' }, student,
    ], new Map());
    assert.equal(resolvedWithoutConflict.outcomes.get('student'), 'recorded');
    assert.equal([...resolvedWithoutConflict.sessions.values()][0].members.has('student'), true);
});

test('retries a conflicted lesson choice at the time of the retry and opens it after the old list closes', () => {
    const previous = { ...lesson, key: 'previous', start: time('10:00:00'), end: time('11:30:00') };
    const next = { ...lesson, key: 'next', id: '43', start: time('11:00:00'), end: time('12:30:00') };
    const opener = { ...scan('first', time('10:00:00'), 'lecturer', [previous]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30 };
    const attempted = { ...scan('second', time('10:45:00'), 'lecturer', [previous, next], 'next'),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 30,
        selectedAt: new Date(time('11:20:00')) };
    const { sessions, outcomes } = buildTimeline([opener, attempted], new Map());
    assert.equal(outcomes.get('second'), 'opened');
    const nextSession = [...sessions.values()].find(({ lesson: item }) => item.key === 'next');
    assert.equal(nextSession.openedAt.toISOString(), time('11:20:00'));
    assert.equal(sessions.size, 2);
});

test('opens a same lecturer next lesson in the same room after the previous attendance cutoff', () => {
    const previous = { ...lesson, key: 'previous', id: '42', start: time('10:00:00'), end: time('11:00:00') };
    const next = { ...lesson, key: 'next', id: '43', start: time('11:00:00'), end: time('12:00:00') };
    const first = { ...scan('first', time('10:00:00'), 'lecturer', [previous]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 15 };
    const second = { ...scan('second', time('10:45:00'), 'lecturer', [previous, next]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 15, attendanceOpenMinutes: 15 };
    const { sessions, outcomes } = buildTimeline([first, second], new Map());
    assert.equal(sessions.size, 2);
    assert.equal(outcomes.get('second'), 'opened');
    assert.deepEqual([...sessions.values()].map(({ lesson: item }) => item.key), ['previous', 'next']);
});

test('an ambiguous lesson starts only after a choice and recomputes buffered participants', () => {
    const choices = [lesson, { ...lesson, id: '43', key: 'second' }];
    const participant = scan('here', time('10:00:10'), 'worker');
    const pending = buildTimeline([scan('open', start, 'lecturer', choices), participant], new Map());
    const selected = buildTimeline([scan('open', start, 'lecturer', choices, 'second'), participant], new Map());
    assert.equal(pending.sessions.size, 0);
    assert.equal(pending.outcomes.get('open'), 'choose_lesson');
    const actual = [...selected.sessions.values()][0];
    assert.equal(actual.lesson.id, '43');
    assert.equal(actual.members.size, 1);
    assert.equal(actual.closesAt.toISOString(), end);
});

test('the opener fixes the configured deadline across later taps', () => {
    const opener = {
        ...scan('open', time('10:33:00'), 'lecturer', [lesson]),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 25,
    };
    const before = {
        ...scan('before', time('10:34:59'), 'student'),
        rulesVersion: ATTENDANCE_RULES_VERSION, attendanceCutoffMinutes: 75,
    };
    const deadline = scan('deadline', time('10:35:00'), 'late');
    const { sessions, outcomes } = buildTimeline([opener, before, deadline], new Map());
    const [session] = sessions.values();
    assert.equal(session.closesAt.toISOString(), time('10:35:00'));
    assert.equal(outcomes.get('before'), 'recorded');
    assert.equal(outcomes.get('deadline'), 'no_session');
});

test('a lecturer opening attempt is rejected exactly at the configured attendance cutoff', () => {
    const cutoff = {
        ...scan('cutoff', time('10:35:00'), 'lecturer', [lesson]),
        rulesVersion: ATTENDANCE_RULES_VERSION,
        attendanceCutoffMinutes: 25,
        attendanceOpenMinutes: 15,
        resolution: 'attendance_cutoff',
    };
    const beforeCutoff = {
        ...cutoff,
        id: 'before-cutoff',
        occurredAt: new Date('2026-11-18T10:34:59.999Z'),
        resolution: 'matched',
    };

    assert.equal(buildTimeline([cutoff], new Map()).outcomes.get('cutoff'), 'attendance_cutoff');
    assert.equal(buildTimeline([beforeCutoff], new Map()).outcomes.get('before-cutoff'), 'opened');
});

test('paired attendance keeps one row and supports the assigned exit or manual closing', () => {
    const tap = (id, at, login, readerId = '49919', readerDirection = 'ENTRY') => ({
        ...scan(id, time(at), login, login === 'lecturer' ? [lesson] : []),
        readerId, readerDirection, exitReaderId: '49921',
    });
    const taps = [
        tap('exit-first', '10:00:00', 'lecturer', '49921', 'EXIT'),
        tap('open', '10:00:01', 'lecturer'),
        tap('student', '10:00:03', 'n57796'),
        tap('student-repeats', '10:00:10', 'n57796'),
        tap('other-entry', '10:01:00', 'n45678', '49920'),
        tap('student-exit', '10:02:00', 'n57796', '49921', 'EXIT'),
        tap('lecturer-entry', '10:03:00', 'lecturer'),
        tap('wrong-exit', '10:04:00', 'lecturer', '49999', 'EXIT'),
    ];
    const open = buildTimeline(taps, new Map());
    const first = [...open.sessions.values()][0];
    assert.equal(first.closesAt, null);
    assert.equal(first.members.size, 1);
    assert.equal(first.members.get('n57796').count, 1);
    assert.equal(first.members.get('n57796').lastAt.toISOString(), time('10:00:03'));
    assert.equal(open.outcomes.get('other-entry'), 'wrong_entry_reader');
    assert.equal(open.outcomes.get('student-exit'), 'exit_ignored');
    assert.equal(open.outcomes.get('lecturer-entry'), 'repeat_tap');
    const closed = buildTimeline([...taps, tap('close', '11:05:00', 'lecturer', '49921', 'EXIT')], new Map());
    assert.equal([...closed.sessions.values()][0].closesAt.toISOString(), time('11:05:00'));
    assert.equal(closed.outcomes.get('close'), 'closed');
    const manualEnd = time('10:05:00');
    const fromPanel = buildTimeline([...taps, tap('late', '10:06:00', 'n11111')],
        new Map([[first.key, new Date(manualEnd)]]));
    assert.equal(fromPanel.sessions.get(first.key).closesAt.toISOString(), manualEnd);
    assert.equal(fromPanel.outcomes.get('late'), 'no_session');
});

test('one reader closes only for the lecturer at least 60 seconds after opening', () => {
    const tap = (id, at, login = 'lecturer') => ({
        ...scan(id, at, login, login === 'lecturer' ? [lesson] : []),
        readerDirection: 'ENTRY', exitReaderId: '49919',
    });
    const taps = [
        tap('open', start),
        tap('early', time('10:00:02')),
        tap('student', time('10:00:10'), 'n57796'),
        tap('just-before', '2026-11-18T10:00:59.999Z'),
        tap('close', time('10:01:00')),
        tap('after-close', time('10:01:20'), 'n54321'),
    ];
    const { outcomes, sessions } = buildTimeline(taps, new Map());
    const [session] = sessions.values();
    assert.equal(outcomes.get('early'), 'close_too_soon');
    assert.equal(outcomes.get('just-before'), 'close_too_soon');
    assert.equal(outcomes.get('close'), 'closed');
    assert.equal(outcomes.get('after-close'), 'no_session');
    assert.equal(session.closesAt.toISOString(), time('10:01:00'));
    assert.deepEqual([...session.members.keys()], ['n57796']);
});

test('cards and the panel can reopen the same list a minute after closing, keeping its attendance and ignoring taps between openings', () => {
    const roomKey = 'group:1';
    const key = JSON.stringify([roomKey, 'lecturer', lesson.key]);
    const tap = (id, at, login = 'lecturer') => ({
        ...scan(id, time(at), login, login === 'lecturer' ? [lesson] : []),
        roomKey, readerDirection: 'ENTRY', exitReaderId: '49919', rulesVersion: ATTENDANCE_RULES_VERSION,
    });
    const events = [
        tap('card-open', '10:00:00'),
        tap('first-student', '10:00:10', 'first'),
        { ...tap('panel-close', '10:00:40'), resolution: MANUAL_ATTENDANCE_CLOSE, selectedKey: key },
        tap('outside', '10:00:41', 'outside'),
        tap('card-reopen-too-soon', '10:00:45'),
        { ...tap('just-before-cooldown', '10:01:39'), occurredAt: new Date('2026-11-18T10:01:39.999Z') },
        tap('card-reopen', '10:01:40'),
        tap('second-student', '10:01:50', 'second'),
        tap('too-soon-after-reopening', '10:02:00'),
        tap('card-close', '10:02:45'),
        { ...tap('panel-reopen-too-soon', '10:02:46'), resolution: MANUAL_ATTENDANCE_OPEN, selectedKey: lesson.key },
        { ...tap('panel-reopen', '10:03:45'), resolution: MANUAL_ATTENDANCE_OPEN, selectedKey: lesson.key },
        tap('first-student-again', '10:03:55', 'first'),
        { ...tap('second-panel-close', '10:04:00'), resolution: MANUAL_ATTENDANCE_CLOSE, selectedKey: key },
    ];
    const { sessions, outcomes } = buildTimeline(events.reverse(), new Map());
    assert.equal(sessions.size, 1);
    const session = sessions.get(key);
    assert.equal(session.openedAt.toISOString(), start);
    assert.equal(session.closesAt.toISOString(), time('10:04:00'));
    assert.deepEqual([...session.members.keys()], ['first', 'second']);
    assert.equal(session.members.get('first').count, 1);
    assert.equal(outcomes.get('panel-close'), 'closed');
    assert.equal(outcomes.get('outside'), 'no_session');
    assert.equal(outcomes.get('card-reopen-too-soon'), 'reopen_too_soon');
    assert.equal(outcomes.get('just-before-cooldown'), 'reopen_too_soon');
    assert.equal(outcomes.get('card-reopen'), 'opened');
    assert.equal(outcomes.get('too-soon-after-reopening'), 'close_too_soon');
    assert.equal(outcomes.get('card-close'), 'closed');
    assert.equal(outcomes.get('panel-reopen-too-soon'), 'reopen_too_soon');
    assert.equal(outcomes.get('panel-reopen'), 'opened');
    assert.equal(outcomes.get('second-panel-close'), 'closed');
});

test('the reopening cooldown applies only to the closed list and keeps openings saved before it', () => {
    const roomKey = 'group:1';
    const other = { ...lesson, key: 'second', id: '43' };
    const tap = (id, at, login = 'lecturer', extra = {}) => ({
        ...scan(id, time(at), login, [login === 'lecturer' ? lesson : other]),
        scheduleId: '123', isLecturer: true, roomKey, readerDirection: 'ENTRY', exitReaderId: '49919',
        rulesVersion: ATTENDANCE_RULES_VERSION, ...extra,
    });
    const closeFirst = (id, at) => ({
        ...tap(id, at), resolution: MANUAL_ATTENDANCE_CLOSE, selectedKey: JSON.stringify([roomKey, 'lecturer', lesson.key]),
    });
    const handover = buildTimeline([
        tap('open', '10:00:00'),
        closeFirst('close', '10:01:00'),
        tap('other-lecturer', '10:01:05', 'next'),
        { ...closeFirst('other-close', '10:02:30'), login: 'next', selectedKey: JSON.stringify([roomKey, 'next', other.key]) },
        tap('next-lesson', '10:02:35', 'lecturer', { candidates: [other] }),
    ], new Map());
    assert.equal(handover.outcomes.get('other-lecturer'), 'opened');
    assert.equal(handover.outcomes.get('other-close'), 'closed');
    assert.equal(handover.outcomes.get('next-lesson'), 'opened');

    const replay = (outcome) => buildTimeline([
        tap('open', '10:00:00'),
        closeFirst('close', '10:01:00'),
        tap('reopen', '10:01:10', 'lecturer', outcome ? { outcome } : {}),
    ], new Map()).outcomes.get('reopen');
    assert.equal(replay(), 'reopen_too_soon');
    assert.equal(replay('opened'), 'opened');
});

test('replays a legacy panel closure without reopening from old rejected taps', () => {
    const tap = (id, at, extra = {}) => ({
        ...scan(id, time(at), 'lecturer', [lesson]), rulesVersion: ATTENDANCE_RULES_VERSION,
        readerDirection: 'ENTRY', exitReaderId: '49919', ...extra,
    });
    const key = JSON.stringify(['test-201', 'lecturer', lesson.key]);
    const manualCloses = new Map([[key, new Date(time('10:01:00'))]]);
    const events = [
        tap('open', '10:00:00'),
        tap('historical-rejection', '10:01:05', { outcome: 'already_closed' }),
        tap('reopen', '10:02:00'),
        tap('close', '10:03:00'),
        tap('past-cutoff', '10:30:00', { resolution: 'attendance_cutoff' }),
    ];
    const { sessions, outcomes } = buildTimeline(events, manualCloses);
    assert.equal(sessions.size, 1);
    assert.equal(sessions.get(key).closesAt.toISOString(), time('10:03:00'));
    assert.equal(outcomes.get('historical-rejection'), 'already_closed');
    assert.equal(outcomes.get('reopen'), 'opened');
    assert.equal(outcomes.get('past-cutoff'), 'attendance_cutoff');
});

test('SmartService RCP inventory groups door records by controller and ignores door metadata', () => {
    const doors = parseSmartServiceDoors('<Reply><item><key><string>DESCRIPTION2</string></key><value>RCP04 - Exit</value></item>' +
        '<Door><PkData>49919</PkData><Description>(01.01.1) RCP04-WI</Description></Door>' +
        '<Door><PkData>49920</PkData><Description>(01.01.2) RCP04-WI - Exit</Description></Door>' +
        '<Door><PkData>49921</PkData><Description>(01.02.1) RCP-05-WI</Description></Door></Reply>');
    assert.deepEqual(doors.map(({ id }) => id), ['49919', '49920', '49921']);
    const devices = groupInventoryByDevice(doors.map((door) => ({ ...door, state: 'unknown' })));
    assert.deepEqual(devices.map(({ id, readers }) => [id, readers.map((reader) => reader.id)]),
        [['RCP-04@01.01', ['49919', '49920']], ['RCP-05@01.02', ['49921']]]);
});

test('SmartService timestamps use Warsaw and snapshot positions do not change event identity', () => {
    const xml = (key) => '<Reply><item><key><string>' + key + '</string></key><value><SmartLinkDataValue>' +
        '<Value>2026-07-15  09:29:07 Access granted 0000:00A1 wisync_22</Value>' +
        '</SmartLinkDataValue></value></item></Reply>';
    const [first] = parseReaderSnapshot(xml('0'), '49919');
    const [next] = parseReaderSnapshot(xml('10'), '49919');
    assert.equal(first.key, next.key);
    assert.equal(first.occurredAt, '2026-07-15T07:29:07.000Z');
    assert.equal(first.alias, 'wisync_22');
    assert.equal(normalizeCardAlias(first.alias), 'WISYNC_22');
    assert.equal(normalizeCardAlias('wi_sync1'), 'WISYNC_1');
    assert.equal(normalizeCardAlias(' WI-SYNC-001 '), 'WISYNC_001');
    assert.equal(first.granted, true);
    assert.equal(parseCampusTime('2026-03-29T02:30:00'), null);
    assert.equal(parseCampusTime('2026-10-25T02:30:00'), null);
    assert.throws(() => parseReaderSnapshot('<!DOCTYPE item><item/>', '49919'));
});

test('SmartService backs off operator login outside its configured schedule', async () => {
    let requests = 0;
    const server = createServer((_request, response) => {
        requests++;
        response.end('<StandardFault><Message>SMARTLINK_INVALID_LOGIN_SCHEDULE. Error Code = 123</Message></StandardFault>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const source = new SmartService(`http://127.0.0.1:${server.address().port}`, 'test', 'examplePassword');
        await assert.rejects(source.read('49919'), /outside its configured schedule/);
        await assert.rejects(source.read('49919'), /outside its configured schedule/);
        assert.equal(requests, 1);
    } finally {
        server.close();
    }
});

test('SmartService inventory distinguishes communication from lock state and service faults', () => {
    assert.deepEqual(parseSmartServiceDoors('<ArrayOfDoor><Door><PkData>49919</PkData><Description>Entrance</Description>' +
        '</Door><Door><Id>49920</Id></Door></ArrayOfDoor>'), [
        { id: '49919', label: 'Entrance' }, { id: '49920', label: null },
    ]);
    assert.deepEqual(parseSmartServiceDoors('<ArrayOfDoor/>'), []);
    assert.throws(() => parseSmartServiceDoors('<StandardFault><Message>SMARTLINK_INVALID_SESSION</Message></StandardFault>'), /INVALID_SESSION/);
    assert.equal(parseSmartServiceDoorState('<Door><Status>Locked</Status><CommunicationState>Connected</CommunicationState></Door>'), 'online');
    assert.equal(parseSmartServiceDoorState('<Door><ControllerFailure>Yes</ControllerFailure><Status>Reader disabled</Status></Door>'), 'offline');
    assert.equal(parseSmartServiceDoorState('<Door><Status>Locked</Status></Door>'), 'unknown');
});
