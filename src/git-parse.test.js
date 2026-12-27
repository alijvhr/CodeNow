import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graphLanes, parseLog, parseNameStatus, parseRecent, parseRefs, parseStatus } from './git-parse.js';

test('parses porcelain status with tracking and renames', () => {
    const status = parseStatus('## main...origin/main [ahead 2, behind 1]\0 M src/a.js\0R  new.js\0old.js\0?? notes.txt\0UU conflict.txt\0');
    assert.equal(status.branch, 'main');
    assert.equal(status.upstream, 'origin/main');
    assert.deepEqual([status.ahead, status.behind], [2, 1]);
    assert.deepEqual(status.files.map((file) => file.state), ['modified', 'renamed', 'untracked', 'conflict']);
    assert.equal(status.files[1].from, 'old.js');
    assert.equal(parseStatus('## No commits yet on dev\0').branch, 'dev');
    assert.ok(parseStatus('## HEAD (no branch)\0').detached);
    assert.equal(parseStatus('## main\0').upstream, '');
});

test('lays out a merge in two lanes', () => {
    const commits = [
        { hash: 'm', parents: ['a', 'b'] },
        { hash: 'b', parents: ['c'] },
        { hash: 'a', parents: ['c'] },
        { hash: 'c', parents: [] },
    ];
    const rows = graphLanes(commits);
    assert.deepEqual(rows.map((row) => row.col), [0, 1, 0, 0]);
    assert.ok(rows[0].width >= 2);
    assert.ok(rows[3].segments.some(([x1, , x2]) => x1 === 1 && x2 === 0), 'the side lane joins back');
});

test('parses log records', () => {
    const [entry] = parseLog('abc\x1fp1 p2\x1fAli\x1fa@x\x1f1700000000\x1fHEAD -> main, origin/main\x1ffix: things\x1e\n');
    assert.deepEqual(entry.parents, ['p1', 'p2']);
    assert.deepEqual(entry.refs, ['HEAD -> main', 'origin/main']);
    assert.equal(entry.subject, 'fix: things');
});

test('parses a name-status list between revisions, with renames', () => {
    assert.deepEqual(parseNameStatus('M\0a b.js\0R087\0old.js\0new.js\0D\0gone.js\0'), [{ code: 'M', path: 'a b.js' }, { code: 'R', path: 'new.js', from: 'old.js' }, { code: 'D', path: 'gone.js' }]);
    assert.deepEqual(parseNameStatus(''), []);
});

test('lists branches without remote HEAD, and recent checkouts first', () => {
    const refs = parseRefs('refs/heads/main\x1fmain\x1forigin/main\x1f[ahead 1]\nrefs/remotes/origin/HEAD\x1forigin\x1f\x1f\nrefs/remotes/origin/main\x1forigin/main\x1f\x1f\n');
    assert.deepEqual(refs.map((ref) => [ref.name, ref.remote]), [['main', false], ['origin/main', true]]);
    assert.equal(refs[0].upstream, 'origin/main');
    assert.deepEqual(parseRecent('commit: x\ncheckout: moving from dev to main\ncheckout: moving from main to dev\n'), ['main', 'dev']);
});
