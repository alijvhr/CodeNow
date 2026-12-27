// Terminal panel click-through against the in-memory backend: `npx vite` running, then `node tests/terminal.browser.mjs [url] [shots dir]`.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT ?? '/usr/lib/node_modules/playwright');
const url = process.argv[2] ?? 'http://localhost:5173';
const shots = process.argv[3];
const browser = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME ?? '/opt/google/chrome/chrome' });
const errors = [];
const step = async (name, fn) => { process.stdout.write(`- ${name}… `); await fn(); console.log('ok'); };
const watch = (page) => {
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
};
const openProject = async (page) => {
    await page.goto(url);
    await page.getByRole('button', { name: 'Open folder' }).click();
    await page.getByRole('button', { name: 'Open this folder' }).click();
    await page.locator('.tree-row', { hasText: 'src' }).waitFor({ state: 'attached' });
};
const rows = (page) => page.locator('.ide-term-surface:not([hidden]) .xterm-rows');
const shows = (page, text) => rows(page).filter({ hasText: text }).waitFor();

try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    watch(page);
    await openProject(page);
    const tabs = page.locator('.ide-term [role="tab"]');
    const size = () => page.evaluate(() => Number(localStorage.getItem('codenow-terminal-font-size')));

    await step('the terminal opens with one tab and takes input', async () => {
        await page.getByRole('button', { name: 'Terminal', exact: true }).click();
        await shows(page, 'Terminals need the CodeNow app.');
        assert.equal(await tabs.count(), 1);
        await page.keyboard.type('first');
        await shows(page, 'first');
        assert.ok(await page.locator('.ide-term-keys').isHidden(), 'no key row on a desktop');
        assert.ok(await page.locator('.extra-keys').isHidden());
    });
    await step('the + menu opens a second tab; switching keeps each buffer', async () => {
        await page.locator('.ide-term').getByRole('button', { name: 'New terminal' }).click();
        await page.locator('.ide-term-menu').getByRole('button', { name: 'New terminal' }).click();
        assert.equal(await tabs.count(), 2);
        await page.keyboard.type('second');
        await shows(page, 'second');
        await tabs.first().click();
        await shows(page, 'first');
        assert.equal(await tabs.first().getAttribute('aria-selected'), 'true');
    });
    await step('closing a tab activates the other', async () => {
        await page.locator('.ide-term-tab').first().getByRole('button', { name: /^Close/ }).click();
        assert.equal(await tabs.count(), 1);
        await shows(page, 'second');
    });
    await step('font larger and smaller', async () => {
        const height = () => rows(page).locator('div').first().evaluate((node) => node.getBoundingClientRect().height);
        const before = await height();
        await page.getByRole('button', { name: 'Increase terminal font size' }).click();
        await page.getByRole('button', { name: 'Increase terminal font size' }).click();
        const larger = await size();
        assert.ok(await height() > before);
        await page.getByRole('button', { name: 'Decrease terminal font size' }).click();
        assert.equal(await size(), larger - 1);
    });
    await step('paste and a saved snippet reach the terminal', async () => {
        await page.evaluate(() => navigator.clipboard.writeText('pasted-text'));
        await page.getByRole('button', { name: 'Paste', exact: true }).click();
        await shows(page, 'pasted-text');
        await page.getByRole('button', { name: 'Snippets' }).click();
        const dialog = page.locator('.ide-term-dialog');
        await dialog.getByLabel('Name').fill('list');
        await dialog.getByLabel('Single-line command').fill('snippet-command');
        await dialog.getByRole('button', { name: 'Add snippet' }).click();
        await dialog.getByRole('button', { name: 'Insert' }).click();
        await dialog.waitFor({ state: 'detached' });
        await shows(page, 'snippet-command');
        if (shots) await page.screenshot({ path: `${shots}/terminal.png` });
    });
    await step('the panel keeps working in its own window and after moving back', async () => {
        const [popup] = await Promise.all([context.waitForEvent('page'), page.locator('[data-detach-panel]').click()]);
        watch(popup);
        await rows(popup).waitFor();
        await popup.locator('.ide-term-surface:not([hidden]) .xterm-screen').click();
        await popup.keyboard.type(' in-popup');
        await shows(popup, 'in-popup');
        const count = () => rows(popup).locator(':scope > div').count();
        const before = await count();
        await popup.setViewportSize({ width: 900, height: 300 });
        await popup.waitForFunction((rowsBefore) => document.querySelector('.ide-term-surface:not([hidden]) .xterm-rows').childElementCount < rowsBefore, before);
        await popup.locator('.ide-term').getByRole('button', { name: 'New terminal' }).click();
        await popup.locator('.ide-term-menu').getByRole('button', { name: 'New terminal' }).click();
        await shows(popup, 'Terminals need the CodeNow app.');
        await popup.getByRole('button', { name: 'Snippets' }).click();
        await popup.locator('.ide-term-dialog').getByRole('button', { name: 'Close' }).click();
        await popup.close();
        await page.locator('[data-app] [data-panel-view="terminal"] .ide-term').waitFor();
        assert.equal(await tabs.count(), 2);
        await tabs.first().click();
        await page.locator('.ide-term-surface:not([hidden]) .xterm-screen').click();
        await page.keyboard.type(' back-again');
        await shows(page, 'back-again');
    });

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    watch(phone);
    await openProject(phone);
    await step('phone: the terminal key row replaces the editor key row; ctrl and arrows work', async () => {
        await phone.getByRole('button', { name: 'Terminal', exact: true }).tap();
        await shows(phone, 'Terminals need the CodeNow app.');
        const keys = phone.locator('.ide-term-keys');
        await keys.waitFor();
        await phone.locator('.ide-term-surface .xterm-screen').tap();
        assert.ok(await phone.locator('.extra-keys').isHidden(), 'only one key row');
        const ctrl = keys.getByRole('button', { name: 'ctrl' });
        await ctrl.tap();
        assert.equal(await ctrl.getAttribute('aria-pressed'), 'true');
        await phone.keyboard.type('c');
        await shows(phone, '^C');
        assert.equal(await ctrl.getAttribute('aria-pressed'), 'false');
        await ctrl.tap();
        await keys.getByRole('button', { name: 'Up arrow' }).tap();
        await shows(phone, '^[[1;5A');
        await keys.getByRole('button', { name: '|' }).tap();
        await shows(phone, '|');
        assert.equal(await phone.evaluate(() => document.activeElement.classList.contains('xterm-helper-textarea')), true);
        if (shots) await phone.screenshot({ path: `${shots}/terminal-phone.png` });
    });
    assert.deepEqual(errors, []);
    console.log('Terminal checks passed');
} finally {
    await browser.close();
}
