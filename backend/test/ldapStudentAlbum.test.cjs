const assert = require('node:assert/strict');
const test = require('node:test');
const { matchStudentsByAlbum } = require('../dist/services/ldapStudentAlbum');

const entry = (username, givenName = 'Imię', surname = 'Nazwisko') => ({
    username, displayName: `${surname} ${givenName}`, givenName, surname, title: 'student', email: '',
});

test('student album lookup maps s<album> to a single <letters><album> directory entry', () => {
    const { matches, ambiguous } = matchStudentsByAlbum(
        ['s54321', 's012388', 'lecturer-two'],
        [entry('ok54321', 'Óla', 'Kęsik'), entry('zs012388', 'Zenon', 'Ślęzak')],
    );

    assert.equal(ambiguous, 0);
    assert.deepEqual([...matches.keys()], ['s54321', 's012388']);
    assert.equal(matches.get('s54321').username, 's54321');
    assert.equal(matches.get('s54321').givenName, 'Óla');
    assert.equal(matches.get('s012388').surname, 'Ślęzak');
});

test('student album lookup rejects longer album numbers and ambiguous matches', () => {
    const { matches, ambiguous } = matchStudentsByAlbum(
        ['s4321', 's11111'],
        [entry('ab54321'), entry('xy4321x'), entry('ab11111'), entry('cd11111')],
    );

    assert.equal(matches.size, 0);
    assert.equal(ambiguous, 1);
});
