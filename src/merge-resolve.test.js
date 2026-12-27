import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoResolve, choose, hasConflicts, merge3, parseConflicts } from './merge-resolve.js';

const conflict = (ours, base, theirs) => ['top', '<<<<<<< HEAD', ...ours, ...(base ? ['||||||| base', ...base] : []), '=======', ...theirs, '>>>>>>> feature', 'end'].join('\n');

test('parses diff3 conflicts', () => {
    const parts = parseConflicts(conflict(['a'], ['b'], ['c']));
    assert.equal(parts.length, 3);
    assert.deepEqual(parts[1].ours, ['a']);
    assert.deepEqual(parts[1].base, ['b']);
    assert.deepEqual(parts[1].theirs, ['c']);
    assert.equal(parts[1].theirsLabel, 'feature');
});

test('resolves identical, one-sided and whitespace-only changes', () => {
    assert.equal(autoResolve(conflict(['x'], null, ['x'])).text, 'top\nx\nend');
    assert.equal(autoResolve(conflict(['b'], ['b'], ['new'])).text, 'top\nnew\nend');
    assert.equal(autoResolve(conflict(['mine'], ['b'], ['b'])).text, 'top\nmine\nend');
    assert.equal(autoResolve(conflict(['f(a,  b)'], null, ['f(a, b)'])).text, 'top\nf(a,  b)\nend');
});

test('merges non-overlapping edits inside one conflict', () => {
    const base = ['one', 'two', 'three', 'four', 'five'];
    const ours = ['ONE', 'two', 'three', 'four', 'five'];
    const theirs = ['one', 'two', 'three', 'four', 'FIVE', 'six'];
    assert.deepEqual(merge3(base, ours, theirs), ['ONE', 'two', 'three', 'four', 'FIVE', 'six']);
    const result = autoResolve(conflict(ours, base, theirs));
    assert.equal(result.resolved, 1);
    assert.equal(result.remaining, 0);
    assert.ok(!hasConflicts(result.text));
});

test('merges edits on adjacent lines, which git reports as a conflict', () => {
    assert.deepEqual(merge3(['a', 'b', 'c'], ['a', 'B', 'c'], ['a', 'b', 'C']), ['a', 'B', 'C']);
    assert.deepEqual(merge3(['a', 'b'], ['a', 'b', 'x'], ['A', 'b']), ['A', 'b', 'x']);
    assert.equal(merge3(['a'], ['a', 'x'], ['a', 'y']), null, 'two insertions at one place');
});

test('keeps real conflicts', () => {
    const result = autoResolve(conflict(['left'], ['b'], ['right']));
    assert.equal(result.remaining, 1);
    assert.ok(hasConflicts(result.text));
    assert.equal(merge3(['a', 'b'], ['a', 'X'], ['a', 'Y']), null);
});

test('chooses a side', () => {
    const text = conflict(['l'], ['b'], ['r']);
    assert.equal(choose(text, 0, 'ours'), 'top\nl\nend');
    assert.equal(choose(text, 0, 'theirs'), 'top\nr\nend');
    assert.equal(choose(text, 0, 'both'), 'top\nl\nr\nend');
});

test('leaves an unterminated marker alone', () => {
    const text = 'a\n<<<<<<< HEAD\nb';
    assert.equal(autoResolve(text).text, text);
});
