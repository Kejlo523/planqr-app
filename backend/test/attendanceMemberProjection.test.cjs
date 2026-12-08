const assert = require('node:assert/strict');
const test = require('node:test');
const { shouldRemoveProjectedMember } = require('../dist/attendance/attendanceMemberProjection');

test('preserves a previously saved attendance while the student lesson is unresolved', () => {
    assert.equal(shouldRemoveProjectedMember('s123456', false, false, new Set(), new Set(['s123456'])), false);
});

test('removes only obsolete automatic attendance without a retained unresolved scan', () => {
    assert.equal(shouldRemoveProjectedMember('s123456', false, false, new Set(), new Set()), true);
    assert.equal(shouldRemoveProjectedMember('s123456', false, false, new Set(['s123456']), new Set()), false);
    assert.equal(shouldRemoveProjectedMember('s123456', true, false, new Set(), new Set()), false);
});
