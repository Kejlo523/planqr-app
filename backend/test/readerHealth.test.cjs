const test = require('node:test');
const assert = require('node:assert/strict');
const { offlineReaders, READER_REPORT_STALE_MS } = require('../dist/attendance/readerHealth');

test('readers are offline without a fresh connected report', () => {
    const now = new Date('2026-12-16T10:00:00Z');
    const at = (msAgo) => new Date(now.getTime() - msAgo);
    const statuses = [
        { readerId: 'fresh', state: 'connected', checkedAt: at(5_000) },
        { readerId: 'edge', state: 'connected', checkedAt: at(READER_REPORT_STALE_MS) },
        { readerId: 'stale', state: 'connected', checkedAt: at(READER_REPORT_STALE_MS + 1) },
        { readerId: 'failed', state: 'unavailable', checkedAt: at(1_000) },
    ];
    assert.deepEqual(offlineReaders(['fresh', 'edge', 'stale', 'failed', 'never', 'fresh'], statuses, now), ['stale', 'failed', 'never']);
    assert.deepEqual(offlineReaders(['fresh'], statuses, now), []);
});
