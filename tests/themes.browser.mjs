// Bookmarks, rainbow brackets, folding and themes in the browser: `npx vite` running, then `node tests/themes.browser.mjs [url] [shots dir]`.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { themes } from '../src/settings.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT ?? '/usr/lib/node_modules/playwright');
const url = process.argv[2] ?? 'http://localhost:5173';
const shots = process.argv[3];
const browser = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME ?? '/opt/google/chrome/chrome' });
const errors = [];
const step = async (name, fn) => { process.stdout.write(`- ${name}… `); await fn(); console.log('ok'); };

try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(url);
    await page.getByRole('button', { name: 'Open folder' }).click();
    await page.getByRole('button', { name: 'Open this folder' }).click();
    await page.locator('.tree-row', { hasText: 'deploy.sh' }).click();
    const content = page.locator('.cm-content').first();
    await content.locator('.cm-rainbow-0').first().waitFor();
    const flags = page.locator('.cm-bookmarks .cm-gutterElement:not([style*="hidden"]) .cm-bookmark');
    const flaggedLine = () => flags.first().evaluate((flag) => {
        const top = flag.getBoundingClientRect().top;
        return [...document.querySelectorAll('.cm-line')].reduce((a, b) => Math.abs(a.getBoundingClientRect().top - top) < Math.abs(b.getBoundingClientRect().top - top) ? a : b).textContent;
    });

    await step('F11 bookmarks a line, which follows typing above it', async () => {
        await content.locator('.cm-line', { hasText: 'release() {' }).click();
        await page.keyboard.press('F11');
        await flags.first().waitFor();
        await page.keyboard.press('Control+Home');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Enter');
        assert.equal(await flaggedLine(), 'release() {');
        await page.keyboard.press('Control+s');
    });
    await step('Ctrl+F11 sets a digit bookmark and Ctrl+1 jumps to it', async () => {
        await content.locator('.cm-line', { hasText: 'cp "$f"' }).click();
        await page.keyboard.press('Control+F11');
        await page.keyboard.press('1');
        await page.keyboard.press('Control+Home');
        await page.keyboard.press('Control+1');
        await page.waitForFunction(() => document.querySelector('[data-status-cursor]').textContent.startsWith('7:'));
    });
    await step('Shift+F11 lists, jumps and deletes; bookmarks survive a reload', async () => {
        const stored = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((key) => key.startsWith('codenow-bookmarks-')))));
        assert.deepEqual(stored.map(({ line, mnemonic, path }) => [path, line, mnemonic]), [['/demo/deploy.sh', 4, ''], ['/demo/deploy.sh', 7, '1']]);
        // The demo backend forgets saved files on reload.
        await page.reload();
        await content.locator('.cm-rainbow-0').first().waitFor();
        assert.equal(await flags.count(), 2);
        await page.keyboard.press('Shift+F11');
        const rows = page.locator('.bookmark-list li');
        assert.equal(await rows.count(), 2);
        assert.match(await rows.last().innerText(), /deploy\.sh:7/);
        await rows.first().locator('.ib').click();
        assert.equal(await rows.count(), 1);
        await rows.first().locator('.result').click();
        await page.waitForFunction(() => document.querySelector('[data-status-cursor]').textContent.startsWith('7:'));
        assert.equal(await flags.count(), 1);
    });
    await step('rainbow classes follow nesting and skip strings; the setting turns them off', async () => {
        await page.keyboard.press('Control+Shift+n');
        await page.locator('.palette-input').fill('main.js');
        await page.keyboard.press('Enter');
        const main = page.locator('.tab-body:not([hidden]) .cm-content');
        await main.locator('.cm-rainbow-1').first().waitFor();
        await page.keyboard.press('Control+Alt+s');
        await page.locator('input[name=rainbowBrackets]').uncheck();
        await page.getByRole('button', { name: 'Done' }).click();
        assert.equal(await page.locator('[class*="cm-rainbow"]').count(), 0);
        await page.keyboard.press('Control+Alt+s');
        await page.locator('input[name=rainbowBrackets]').check();
        await page.getByRole('button', { name: 'Done' }).click();
        await page.locator('.tab', { hasText: 'deploy.sh' }).click();
    });
    await step('every theme changes the tokens', async () => {
        const seen = new Set();
        for (const { id, dark } of themes.filter((theme) => theme.id !== 'system')) {
            await page.keyboard.press('Control+Alt+s');
            await page.locator('select[name=theme]').selectOption(id);
            await page.getByRole('button', { name: 'Done' }).click();
            const look = await page.evaluate(() => {
                const color = (node) => getComputedStyle(node).color;
                const editor = [...document.querySelectorAll('.cm-editor')].find((node) => node.offsetParent);
                return { theme: document.documentElement.dataset.theme, scheme: document.documentElement.dataset.scheme,
                    bg: getComputedStyle(editor).backgroundColor, bracket: color(editor.querySelector('.cm-rainbow-0')),
                    term: getComputedStyle(document.documentElement).getPropertyValue('--term-red').trim() };
            });
            assert.equal(look.theme, dark ? 'dark' : 'light', id);
            assert.equal(look.scheme, id);
            seen.add(`${look.bg} ${look.bracket} ${look.term}`);
            if (shots) await page.screenshot({ path: `${shots}/theme-${id}.png` });
        }
        assert.equal(seen.size, themes.length - 1);
    });
    await step('a stream-language block folds; collapse and expand all', async () => {
        const placeholders = page.locator('.tab-body:not([hidden]) .cm-foldPlaceholder');
        const shown = page.locator('.tab-body:not([hidden]) .cm-content');
        await shown.locator('.cm-line', { hasText: 'for f in' }).click();
        await page.keyboard.press('Control+Shift+.');
        await placeholders.first().waitFor();
        assert.doesNotMatch(await shown.innerText(), /cp "\$f"/);
        await placeholders.first().click();
        assert.match(await shown.innerText(), /cp "\$f"/);
        const menu = async (label) => {
            await page.locator('[data-toolbar-more]').click();
            await page.getByRole('menuitem', { name: label }).click();
        };
        await menu('Collapse All');
        assert.doesNotMatch(await shown.innerText(), /release\n|for f in/);
        await menu('Expand All');
        assert.equal(await placeholders.count(), 0);
    });
    assert.deepEqual(errors, []);
    console.log('Theme checks passed');
} finally {
    await browser.close();
}
