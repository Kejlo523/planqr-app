const assert = require('node:assert/strict');
const test = require('node:test');
const { createServer } = require('node:http');

test('reads the matching student timetable by album and applies the configured opening window', async () => {
    let requestUrl;
    const server = createServer((request, response) => {
        requestUrl = new URL(request.url, 'http://127.0.0.1');
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify([[], {
            id: 501, title: 'Algebra', room: 'WI WI2-201', group_name: 'A',
            start: '2026-03-10T09:15:00+01:00', end: '2026-03-10T10:00:00+01:00',
        }, {
            id: 502, title: 'Physics', room: 'WI WI2-202', group_name: 'B',
            start: '2026-03-10T09:16:00+01:00', end: '2026-03-10T10:00:00+01:00',
        }]));
    }).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const address = server.address();
    Object.assign(process.env, {
        NODE_ENV: 'test', PORT: '3000', DISABLE_HTTPS: 'true', BACKEND_PUBLIC_URL: 'http://127.0.0.1:3000', CORS_ORIGIN: '*',
        DATABASE_URL: 'postgresql://test:test@127.0.0.1:5432/test', JWT_SECRET: 'test-secret',
        LDAP_URL: 'ldap://127.0.0.1:389', LDAP_DN: 'uid=%s,dc=test',
        ZUT_SCHEDULE_STUDENT_URL: `http://127.0.0.1:${address.port}/schedule_student.php`,
    });
    try {
        const { findStudentLessons } = require('../dist/attendance/schedule');
        const at = new Date('2026-03-10T08:00:00.000Z');
        const lessons = await findStudentLessons('012345', at, undefined, 15);
        assert.equal(requestUrl.pathname, '/schedule_student.php');
        assert.equal(requestUrl.searchParams.get('number'), '012345');
        assert.deepEqual(lessons.map(({ id }) => id), ['501']);
    } finally {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
});
