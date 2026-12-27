// Browser click-through of the UI against the in-memory backend: `npx vite` running, then `node tests/ui.browser.mjs [url] [shots dir]`.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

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

    await step('open a folder from the welcome screen', async () => {
        await page.getByRole('button', { name: 'Open folder' }).click();
        await page.getByRole('button', { name: 'Open this folder' }).click();
        await page.locator('.tree-row', { hasText: 'src' }).waitFor();
    });
    await step('open a file from the tree and edit it', async () => {
        await page.locator('.tree-row', { hasText: 'src' }).click();
        await page.locator('.tree-row', { hasText: 'main.js' }).click();
        await page.locator('.cm-content').first().waitFor();
        await page.locator('.cm-content').first().click();
        await page.keyboard.press('Control+End');
        await page.keyboard.type('const extra = 1;');
        await page.locator('.tab .dirty').waitFor();
        await page.keyboard.press('Control+d');
        assert.match(await page.locator('.cm-content').first().innerText(), /const extra = 1;\nconst extra = 1;/);
    });
    await step('Ctrl+W extends and Ctrl+Shift+W shrinks the selection', async () => {
        await page.keyboard.press('Home');
        await page.keyboard.press('Control+w');
        await page.keyboard.press('Control+w');
        const grown = await page.evaluate(() => getSelection().toString().length);
        await page.keyboard.press('Control+Shift+w');
        const shrunk = await page.evaluate(() => getSelection().toString().length);
        assert.ok(grown > shrunk, `grown ${grown} > shrunk ${shrunk}`);
    });
    await step('Ctrl+S saves', async () => {
        await page.keyboard.press('Control+s');
        await page.locator('.tab .dirty').waitFor({ state: 'detached' });
    });
    await step('completion offers keywords and buffer words', async () => {
        await page.keyboard.press('Control+End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('con');
        await page.keyboard.press('Control+Space');
        await page.locator('.cm-tooltip-autocomplete').waitFor();
        const options = await page.locator('.cm-completionLabel').allInnerTexts();
        assert.ok(options.includes('const') && options.includes('console'), options.join(','));
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+z');
    });
    await step('Shift Shift opens Search Everywhere and opens a file', async () => {
        await page.keyboard.press('Shift');
        await page.keyboard.press('Shift');
        await page.locator('.palette-input').fill('util');
        await page.keyboard.press('Enter');
        await page.locator('.tab[aria-selected="true"]', { hasText: 'util.js' }).waitFor();
    });
    await step('Ctrl+\\ splits into panes', async () => {
        await page.keyboard.press('Control+\\');
        assert.equal(await page.locator('.pane').count(), 2);
        if (shots) await page.screenshot({ path: `${shots}/desktop-panes.png` });
    });
    await step('Find in Files lists matches', async () => {
        await page.keyboard.press('Control+Shift+f');
        await page.locator('input[name=query]').fill('greet');
        await page.locator('.result').first().waitFor();
        assert.ok(await page.locator('.result').count() >= 2);
    });
    await step('markdown preview renders', async () => {
        await page.keyboard.press('Control+Shift+n');
        await page.locator('.palette-input').fill('README');
        await page.keyboard.press('Enter');
        await page.getByRole('button', { name: 'Preview' }).last().click();
        await page.locator('.rendered-preview h1', { hasText: 'Demo' }).waitFor();
        if (shots) await page.screenshot({ path: `${shots}/preview.png` });
    });
    await step('settings switch the theme and the view mode back to tabs', async () => {
        await page.keyboard.press('Control+Alt+s');
        await page.locator('select[name=theme]').selectOption('dark');
        await page.locator('select[name=viewMode]').selectOption('tabs');
        await page.getByRole('button', { name: 'Done' }).click();
        assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
        assert.equal(await page.locator('.pane').count(), 1);
        if (shots) await page.screenshot({ path: `${shots}/desktop-dark.png` });
    });
    await step('the layout survives a reload', async () => {
        await page.reload();
        await page.locator('.tab', { hasText: 'README.md' }).waitFor();
    });

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    phone.on('pageerror', (error) => errors.push(error.message));
    await phone.goto(url);
    await step('phone: bottom tool bar, full-screen project view, key row', async () => {
        await phone.getByRole('button', { name: 'Open folder' }).tap();
        await phone.getByRole('button', { name: 'Open this folder' }).tap();
        const bar = await phone.locator('.activity').boundingBox();
        assert.ok(bar.y > 700, 'tool bar at the bottom');
        await phone.getByRole('button', { name: 'Project', exact: true }).tap();
        await phone.locator('.tree-row', { hasText: 'app.py' }).tap();
        await phone.locator('.cm-content').waitFor();
        assert.ok(await phone.locator('.sidebar').isHidden(), 'opening a file closes the tool window');
        await phone.locator('.cm-content').tap();
        await phone.locator('.extra-keys:not([hidden])').waitFor();
        await phone.getByRole('button', { name: '{' }).tap();
        assert.match(await phone.locator('.cm-content').innerText(), /\{/);
        if (shots) await phone.screenshot({ path: `${shots}/phone.png` });
    });
    assert.deepEqual(errors, []);
    console.log('UI checks passed');
} finally {
    await browser.close();
}
