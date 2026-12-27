import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, defaults } from './settings.js';

test('settings are clamped and sanitized', () => {
    const value = normalize({ fontSize: 99, tabSize: 0, fontFamily: 'x;}body{', viewMode: 'nope', autoFetch: -3 });
    assert.equal(value.fontSize, 40);
    assert.equal(value.tabSize, 1);
    assert.equal(value.fontFamily, '');
    assert.equal(value.viewMode, defaults.viewMode);
    assert.equal(value.autoFetch, 0);
    assert.equal(normalize({ fontFamily: "'JetBrains Mono', monospace" }).fontFamily, "'JetBrains Mono', monospace");
});
