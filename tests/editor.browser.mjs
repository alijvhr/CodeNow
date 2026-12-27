// Browser checks of the editor's code intelligence against the in-memory backend: `npx vite` running, then `node tests/editor.browser.mjs [url] [shots dir]`.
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
    await page.getByRole('button', { name: 'Open folder' }).click();
    await page.getByRole('button', { name: 'Open this folder' }).click();
    await page.locator('.tree-row', { hasText: 'src' }).click();
    const active = (name) => page.locator('.tab[aria-selected="true"]', { hasText: name }).waitFor();
    const selection = () => page.evaluate(() => getSelection().toString());
    const content = page.locator('.cm-content:visible');

    await step('Shift Shift finds a class name', async () => {
        await page.keyboard.press('Shift');
        await page.keyboard.press('Shift');
        await page.locator('.palette-input').fill('UserServ');
        await page.locator('.palette-list li', { hasText: 'UserService' }).filter({ hasText: 'user-service.js:6' }).click();
        await active('user-service.js');
    });
    await step('doc block tags, types and variables are highlighted', async () => {
        await page.locator('.cm-doc-tag', { hasText: '@param' }).waitFor();
        assert.equal(await page.locator('.cm-doc-type').first().innerText(), 'Map<string, number>');
        assert.equal(await page.locator('.cm-doc-variable').first().innerText(), '$seed');
        if (shots) await page.screenshot({ path: `${shots}/doc-block.png` });
    });
    await step('Go to Class (Ctrl+N)', async () => {
        await page.keyboard.press('Control+n');
        await page.locator('.palette-input').fill('UserService');
        assert.equal(await page.locator('.palette-list li[role=option]').count(), 1);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
    });
    await step('Ctrl+click jumps to a definition in another file', async () => {
        await page.locator('.tree-row', { hasText: 'main.js' }).click();
        await active('main.js');
        const word = content.locator('.cm-line', { hasText: 'console.log' }).getByText('greet', { exact: true });
        await page.keyboard.down('Control');
        await word.hover();
        await page.locator('.cm-goto-link', { hasText: 'greet' }).waitFor();
        await word.click();
        await page.keyboard.up('Control');
        await active('util.js');
    });
    await step('Ctrl+B with no definition says so', async () => {
        await page.locator('.tab', { hasText: 'main.js' }).click();
        await content.locator('.cm-line', { hasText: 'console.log' }).click({ position: { x: 20, y: 8 } });
        await page.keyboard.press('Control+b');
        await page.getByText('No definition found for console').waitFor();
    });
    await step('Ctrl+W selects the word first, then grows and shrinks', async () => {
        await content.locator('.cm-line', { hasText: 'const name' }).getByText('world').click();
        await page.keyboard.press('Control+w');
        assert.equal(await selection(), 'world');
        await page.keyboard.press('Control+w');
        assert.equal(await selection(), "'world'");
        await page.keyboard.press('Control+Shift+w');
        assert.equal(await selection(), 'world');
    });
    await step('Ctrl+P shows the parameter hint; Escape closes it', async () => {
        await page.keyboard.press('Control+End');
        await page.keyboard.type('greet(');
        await page.locator('.cm-param-hint', { hasText: 'greet(name)' }).waitFor();
        assert.equal(await page.locator('.cm-param-hint strong').innerText(), 'name');
        await page.keyboard.press('Escape');
        await page.locator('.cm-param-hint').waitFor({ state: 'detached' });
        await page.keyboard.press('Control+p');
        await page.locator('.cm-param-hint').waitFor();
        if (shots) await page.screenshot({ path: `${shots}/hint.png` });
        await page.keyboard.press('End');
        await page.keyboard.type(';');
        await page.locator('.cm-param-hint').waitFor({ state: 'detached' });
    });
    await step('completion offers a project symbol with its signature', async () => {
        await page.keyboard.press('Enter');
        await page.keyboard.type('UserS');
        const option = page.locator('.cm-tooltip-autocomplete li', { hasText: 'UserService' });
        await option.waitFor();
        assert.equal(await option.count(), 1);
        assert.match(await option.innerText(), /class UserService/);
    });
    await step('the status bar shows the code path; a folder crumb reveals it', async () => {
        await page.keyboard.press('Escape');
        await page.locator('.tree-row', { hasText: 'page.php' }).click();
        await active('page.php');
        await content.getByText('return').click();
        const crumbs = page.locator('.crumbs');
        await page.locator('.crumbs .crumb', { hasText: 'title' }).waitFor();
        assert.deepEqual(await crumbs.locator('.crumb').allInnerTexts(), ['demo', 'src', 'page.php', 'Page', 'title']);
        await crumbs.locator('.crumb', { hasText: 'Page' }).last().click();
        await page.locator('.crumbs .crumb', { hasText: 'title' }).waitFor({ state: 'detached' });
        await crumbs.locator('.crumb', { hasText: 'src' }).click();
        await page.locator('.tree-row[aria-selected="true"]', { hasText: 'src' }).waitFor();
    });
    await step('Shift+F6 renames a PHP variable in its function', async () => {
        await content.locator('.cm-line', { hasText: 'title(' }).click();
        await page.keyboard.press('End');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Shift+F6');
        await page.getByRole('textbox', { name: 'New name for $user' }).fill('person');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('.rename-preview li').count(), 2);
        await page.getByRole('button', { name: 'Do Refactor' }).click();
        await page.locator('.cm-line', { hasText: 'title($person)' }).waitFor();
        assert.match(await content.innerText(), /\. \$person;/);
    });
    await step('Shift+F6 renames across the project', async () => {
        await page.locator('.tree-row', { hasText: 'util.js' }).click();
        await active('util.js');
        await content.getByText('greet').click();
        await page.keyboard.press('Shift+F6');
        await page.getByRole('textbox', { name: 'New name for greet' }).fill('salute');
        await page.keyboard.press('Enter');
        await page.locator('.rename-preview li', { hasText: 'src/main.js' }).first().waitFor();
        await page.getByRole('button', { name: 'Do Refactor' }).click();
        await page.locator('.tab', { hasText: 'main.js' }).click();
        await page.locator('.cm-line', { hasText: 'console.log(salute(name))' }).waitFor();
    });
    await step('a translation key shows its value and Ctrl+B lists the locales', async () => {
        await page.locator('.tab', { hasText: 'page.php' }).click();
        const key = content.getByText("'messages.welcome'");
        await key.hover();
        await page.locator('.cm-param-hint', { hasText: 'en: Welcome, friend' }).waitFor();
        await key.click();
        await page.keyboard.press('Control+b');
        await page.locator('.menu-item', { hasText: 'fa:' }).click();
        await active('messages.php');
        await page.locator('.cm-line', { hasText: 'خوش آمدید' }).waitFor();
    });
    assert.deepEqual(errors, []);
    console.log('Editor checks passed');
} finally {
    await browser.close();
}
