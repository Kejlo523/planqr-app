const assert = require('node:assert/strict');
const test = require('node:test');
const { attendanceNotification } = require('../dist/attendance/attendanceNotification');

test('notifies only after the backend confirms that the list was opened', () => {
    assert.deepEqual(attendanceNotification({ id: 'opened-1', outcome: 'opened', attendanceCutoffMinutes: 30 }), {
        id: 'opened-1', outcome: 'opened', message: 'Lista obecności została otwarta.',
    });
    for (const outcome of ['received', 'pending', 'room_in_use', 'repeat_tap', 'no_match']) {
        assert.equal(attendanceNotification({ id: outcome, outcome, attendanceCutoffMinutes: 30 }), null);
    }
});

test('uses the cutoff saved for the scan rather than a fixed opening window', () => {
    assert.equal(attendanceNotification({ id: 'cutoff-1', outcome: 'attendance_cutoff', attendanceCutoffMinutes: 15 }).message,
        'Zapis obecności kończy się 15 minut przed końcem zajęć. Nie można już otworzyć listy.');
    assert.equal(attendanceNotification({ id: 'cutoff-2', outcome: 'attendance_cutoff', attendanceCutoffMinutes: 25 }).message,
        'Zapis obecności kończy się 25 minut przed końcem zajęć. Nie można już otworzyć listy.');
});

test('formats Polish minute forms at their grammar boundaries', () => {
    assert.match(attendanceNotification({ id: 'one', outcome: 'attendance_cutoff', attendanceCutoffMinutes: 1 }).message, /1 minutę/);
    assert.match(attendanceNotification({ id: 'four', outcome: 'attendance_cutoff', attendanceCutoffMinutes: 24 }).message, /24 minuty/);
    assert.match(attendanceNotification({ id: 'eleven', outcome: 'attendance_cutoff', attendanceCutoffMinutes: 11 }).message, /11 minut/);
});
