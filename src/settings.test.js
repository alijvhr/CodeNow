import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalize, defaults, themes } from './settings.js';

test('settings are clamped and sanitized', () => {
    const value = normalize({ fontSize: 99, tabSize: 0, fontFamily: 'x;}body{', viewMode: 'nope', autoFetch: -3 });
    assert.equal(value.fontSize, 40);
    assert.equal(value.tabSize, 1);
    assert.equal(value.fontFamily, '');
    assert.equal(value.viewMode, defaults.viewMode);
    assert.equal(value.autoFetch, 0);
    assert.equal(normalize({ fontFamily: "'JetBrains Mono', monospace" }).fontFamily, "'JetBrains Mono', monospace");
});

test('every named theme is accepted, knows its brightness and defines its tokens', () => {
    const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
    assert.equal(normalize({ theme: 'nope' }).theme, defaults.theme);
    for (const { id, dark } of themes.filter((theme) => theme.id !== 'system')) {
        assert.equal(normalize({ theme: id }).theme, id);
        if (id === 'dark' || id === 'light') continue;
        const block = css.split(`:root[data-scheme="${id}"] {`)[1]?.split('}')[0] ?? '';
        for (const token of ['bg', 'editor-bg', 'syn-keyword', 'doc-tag', 'rainbow-6', 'term-bright-white']) assert.ok(block.includes(`--${token}:`), `${id} --${token}`);
        const [r, g, b] = [1, 3, 5].map((at) => parseInt(/--editor-bg: (#\w{6})/.exec(block)[1].slice(at, at + 2), 16));
        assert.equal((r * 299 + g * 587 + b * 114) / 1000 < 128, dark, `${id} brightness`);
    }
});
