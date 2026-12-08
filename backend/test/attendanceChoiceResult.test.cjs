const assert = require('node:assert/strict');
const test = require('node:test');
const { attendanceChoiceResult } = require('../dist/attendance/attendanceChoiceResult');

test('a room conflict is returned as a failed choice and can be retried', () => {
    const result = attendanceChoiceResult('room_in_use');
    assert.equal(result.status, 409);
    assert.equal(result.body.outcome, 'room_in_use');
    assert.match(result.body.message, /ponowić wybór/);
});

test('only an opened outcome is reported as a successful choice', () => {
    assert.equal(attendanceChoiceResult('opened').status, 200);
    assert.equal(attendanceChoiceResult('repeat_tap').status, 409);
});
