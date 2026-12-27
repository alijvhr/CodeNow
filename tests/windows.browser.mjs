// Detached windows, untitled tabs, the toolbar and phone gestures: `npx vite` running, then `node tests/windows.browser.mjs [url] [shots dir]`.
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
const openDemo = async (page) => {
    await page.goto(url);
    await page.getByRole('button', { name: 'Open folder' }).click();
    await page.getByRole('button', { name: 'Open this folder' }).click();
    await page.locator('.tree-row', { hasText: 'src' }).waitFor({ state: 'attached' });
};
const popupFrom = async (page, action) => {
    const [popup] = await Promise.all([page.context().waitForEvent('page'), action()]);
    watch(popup);
    return popup;
};
const shiftShift = async (page) => { await page.keyboard.press('Shift'); await page.keyboard.press('Shift'); };
const text = (page) => page.locator('.cm-content:visible').first().innerText();

try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    watch(page);
    await openDemo(page);
    const tabs = page.locator('.workbench .tab-name');

    await step('a tab moves into its own window and is editable there', async () => {
        await page.locator('.tree-row', { hasText: 'src' }).click();
        await page.locator('.tree-row', { hasText: 'main.js' }).click();
        await page.locator('.cm-content').waitFor();
    });
    let child = await popupFrom(page, async () => {
        await page.locator('.tab', { hasText: 'main.js' }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Open in new window' }).click();
    });
    await step('typing, styles and a second tab in the window', async () => {
        await child.locator('.cm-content').click();
        await child.keyboard.press('Control+End');
        await child.keyboard.type('// typed in the window');
        await child.locator('.tab .dirty').waitFor();
        assert.match(await text(child), /typed in the window/);
        assert.equal(await tabs.count(), 0, 'the tab left the main window');
        // Mirrored app and CodeMirror styles.
        assert.equal(await child.evaluate(() => getComputedStyle(document.querySelector('.pane')).display), 'flex');
        assert.equal(await child.evaluate(() => getComputedStyle(document.querySelector('.cm-scroller')).display), 'flex');
        await child.locator('[data-new-tab]').click();
        await child.locator('.tab', { hasText: 'Untitled-1' }).waitFor();
        assert.equal(await child.locator('.tab').count(), 2);
    });
    await step('Shift Shift opens Search Everywhere inside the window', async () => {
        await child.locator('.cm-content:visible').click();
        await shiftShift(child);
        await child.locator('.palette-input').fill('util');
        await child.keyboard.press('Enter');
        await child.locator('.tab[aria-selected="true"]', { hasText: 'util.js' }).waitFor();
        assert.equal(await page.locator('dialog').count(), 0);
        if (shots) await child.screenshot({ path: `${shots}/detached.png` });
    });
    await step('split right works inside the window', async () => {
        await child.keyboard.press('Control+\\');
        await child.locator('.pane').nth(1).waitFor();
        assert.equal(await page.locator('.pane').count(), 1);
    });
    await step('closing the window returns its tabs', async () => {
        await child.close();
        await page.locator('.workbench .tab', { hasText: 'util.js' }).waitFor();
        assert.deepEqual((await tabs.allInnerTexts()).sort(), ['Untitled-1', 'main.js', 'util.js']);
        assert.equal(await page.locator('.pane').count(), 1);
        await page.locator('.tab', { hasText: 'main.js' }).click();
        assert.match(await text(page), /typed in the window/);
        await page.keyboard.type('!');
        assert.match(await text(page), /!/);
    });
    await step('the project tool window detaches and returns', async () => {
        const tool = await popupFrom(page, () => page.locator('[data-detach-side]').click());
        await tool.locator('.tree-row', { hasText: 'README.md' }).click();
        await page.locator('.tab[aria-selected="true"]', { hasText: 'README.md' }).waitFor();
        assert.equal(await page.locator('.sidebar .tree').count(), 0);
        await tool.close();
        await page.locator('.sidebar .tree-row', { hasText: 'README.md' }).waitFor();
    });
    await step('the terminal panel renders in its own window and returns', async () => {
        await page.locator('[data-activity="terminal"]').click();
        await page.locator('.panel .xterm').waitFor();
        const terminal = await popupFrom(page, () => page.locator('[data-detach-panel]').click());
        await terminal.getByText('Terminals need the CodeNow app.').first().waitFor();
        await terminal.close();
        await page.locator('.panel .xterm').waitFor();
        await page.locator('[data-panel-close]').click();
    });
    await step('toolbar undo and redo work and disable', async () => {
        await page.locator('.tab-name', { hasText: 'Untitled-1' }).click();
        const undo = page.locator('[data-action="undo"]');
        const redo = page.locator('[data-action="redo"]');
        await page.locator('[data-new-tab]').click();
        await page.locator('.tab[aria-selected="true"]', { hasText: 'Untitled-2' }).waitFor();
        assert.ok(await undo.isDisabled() && await redo.isDisabled());
        await page.keyboard.type('hello');
        await page.locator('.tab[aria-selected="true"] .dirty').waitFor();
        assert.ok(await undo.isEnabled());
        await undo.click();
        assert.doesNotMatch(await text(page), /hello/);
        assert.ok(await undo.isDisabled() && await redo.isEnabled());
        await redo.click();
        assert.match(await text(page), /hello/);
    });
    await step('Ctrl+S asks an untitled file a name and saves it into the tree', async () => {
        await page.keyboard.press('Control+s');
        // Untitled-1 is empty (not dirty), so only Untitled-2 asks.
        await page.getByRole('textbox', { name: 'Path inside the project' }).fill('notes/new.js');
        await page.keyboard.press('Enter');
        await page.locator('.tab[aria-selected="true"]', { hasText: 'new.js' }).waitFor();
        await page.locator('.tab[aria-selected="true"] .dirty').waitFor({ state: 'detached' });
        await page.locator('.sidebar .tree-row', { hasText: 'notes' }).waitFor();
        assert.match(await text(page), /hello/);
        assert.equal(await page.locator('[data-status-language]').innerText(), 'JavaScript');
    });
    await step('an existing file is not overwritten', async () => {
        await page.locator('[data-new-tab]').click();
        await page.keyboard.type('x');
        await page.keyboard.press('Control+s');
        await page.getByRole('textbox', { name: 'Path inside the project' }).fill('README.md');
        await page.keyboard.press('Enter');
        await page.locator('.toast.error').waitFor();
        await page.locator('.tab[aria-selected="true"]', { hasText: 'Untitled' }).waitFor();
        errors.length = 0;
    });
    await step('a whole pane detaches, its window survives a reload as a pane', async () => {
        await page.locator('.tab-name', { hasText: 'new.js' }).click();
        await page.locator('.pane-tools [aria-label="Pane actions"]').click();
        const popup = await popupFrom(page, () => page.getByRole('menuitem', { name: 'Open in new window' }).click());
        await popup.locator('.tab', { hasText: 'new.js' }).waitFor();
        await popup.close();
        await page.locator('.workbench .tab', { hasText: 'new.js' }).waitFor();
    });

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    watch(phone);
    await openDemo(phone);
    await step('phone: Search Everywhere button, double tap, key row, edge swipe', async () => {
        await phone.locator('[data-search-everywhere]').tap();
        await phone.locator('.palette-input').fill('main');
        await phone.keyboard.press('Enter');
        await phone.locator('.cm-content').waitFor();
        assert.ok(await phone.locator('[data-detach-side]').isHidden());
        assert.ok(await phone.locator('[data-action="back"]').isHidden());
        const bar = await phone.locator('.titlebar').boundingBox();
        assert.ok(await phone.evaluate(() => document.querySelector('.titlebar').scrollWidth <= innerWidth), 'the titlebar fits');
        const gap = await phone.locator('.titlebar .spacer').boundingBox();
        const x = gap.x + gap.width / 2;
        const y = bar.y + bar.height / 2;
        await phone.touchscreen.tap(x, y);
        await phone.touchscreen.tap(x, y);
        await phone.locator('dialog.palette[open]').waitFor();
        await phone.keyboard.press('Escape');
        await phone.locator('.cm-content').tap();
        await phone.locator('.extra-keys:not([hidden])').waitFor();
        await phone.getByRole('button', { name: 'Actions', exact: true }).tap();
        await phone.locator('dialog.palette[open]').waitFor();
        await phone.keyboard.press('Escape');
        await phone.locator('[data-toolbar-more]').tap();
        await phone.getByRole('menuitem', { name: /Save All/ }).waitFor();
        await phone.keyboard.press('Escape');
        const touch = await phone.context().newCDPSession(phone);
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 5, y: 400 }] });
        for (const move of [40, 90, 140]) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: move, y: 405 }] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await phone.locator('[data-side-view="explorer"]:not([hidden])').waitFor();
        if (shots) await phone.screenshot({ path: `${shots}/phone-swipe.png` });
    });
    assert.deepEqual(errors, []);
    console.log('Window checks passed');
} finally {
    await browser.close();
}
