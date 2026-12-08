const assert = require('node:assert/strict');
const test = require('node:test');
const {
    attendanceCutoffOptions, attendanceOpenOptions, attendanceSettingsInput,
} = require('../dist/attendance/attendanceSettings');
const { DEFAULT_ATTENDANCE_OPEN_MINUTES } = require('../dist/attendance/timeline');

test('opening window defaults to 15 minutes and supports configurable five-minute steps', () => {
    assert.equal(DEFAULT_ATTENDANCE_OPEN_MINUTES, 15);
    assert.deepEqual(attendanceOpenOptions, Array.from({ length: 12 }, (_, index) => 5 + index * 5));
    assert.equal(attendanceSettingsInput.safeParse({ attendanceOpenMinutes: 5 }).success, true);
    assert.equal(attendanceSettingsInput.safeParse({ attendanceOpenMinutes: 60 }).success, true);
    assert.equal(attendanceSettingsInput.safeParse({ attendanceOpenMinutes: 10 }).success, true);
    assert.equal(attendanceSettingsInput.safeParse({ attendanceOpenMinutes: 7 }).success, false);
    assert.equal(attendanceSettingsInput.safeParse({ attendanceOpenMinutes: 65 }).success, false);
});

test('opening time configuration remains independent of the attendance cutoff setting', () => {
    assert.deepEqual(attendanceSettingsInput.parse({ attendanceOpenMinutes: 30 }), { attendanceOpenMinutes: 30 });
    assert.deepEqual(attendanceSettingsInput.parse({ attendanceCutoffMinutes: 25 }), { attendanceCutoffMinutes: 25 });
    assert.equal(attendanceSettingsInput.safeParse({}).success, false);
    assert.deepEqual(attendanceCutoffOptions, Array.from({ length: 13 }, (_, index) => 15 + index * 5));
});
