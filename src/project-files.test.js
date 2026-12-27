import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fuzzy, searchPattern } from './project-files.js';

test('fuzzy ranks file names above paths', () => {
    const files = ['src/main.js', 'docs/maintenance.md', 'src/workbench/manager.js'];
    const ranked = [...files].sort((a, b) => fuzzy('main', b) - fuzzy('main', a));
    assert.equal(ranked[0], 'src/main.js');
    assert.equal(fuzzy('xyz', 'src/main.js'), -1);
    assert.ok(fuzzy('wbm', 'src/workbench/manager.js') > 0);
});

test('search patterns honour options', () => {
    assert.ok(searchPattern({ query: 'a.b', regex: false }).test('xa.b'));
    assert.ok(!searchPattern({ query: 'a.b', regex: false }).test('axb'));
    assert.ok(!searchPattern({ query: 'cat', word: true }).test('concat'));
    assert.ok(!searchPattern({ query: 'Cat', matchCase: true }).test('cat'));
});
