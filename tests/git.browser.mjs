// Git flows in the browser against real repositories through the test bridge:
// `CODENOW_BRIDGE=1 npx vite --port 5174`, then `node tests/git.browser.mjs [url]`.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT ?? '/usr/lib/node_modules/playwright');
const url = process.argv[2] ?? 'http://localhost:5174';
const root = mkdtempSync(path.join(tmpdir(), 'codenow-git-'));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
const origin = path.join(root, 'origin.git');
const mine = path.join(root, 'mine');
const theirs = path.join(root, 'theirs');
git(root, 'init', '-q', '--bare', '-b', 'main', origin);
git(root, 'clone', '-q', origin, theirs);
writeFileSync(path.join(theirs, 'file.txt'), 'one\ntwo\nthree\nfour\n');
git(theirs, 'add', '.');
git(theirs, 'commit', '-qm', 'init');
git(theirs, 'push', '-q', 'origin', 'HEAD:main');
git(root, 'clone', '-q', origin, mine);
git(mine, 'config', 'user.name', 'Me');
git(mine, 'config', 'user.email', 'me@example.com');
const theirsCommit = (content, message) => {
    writeFileSync(path.join(theirs, 'file.txt'), content);
    git(theirs, 'commit', '-qam', message);
    git(theirs, 'push', '-q', 'origin', 'HEAD:main');
};

const browser = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME ?? '/opt/google/chrome/chrome' });
const errors = [];
const step = async (name, fn) => { process.stdout.write(`- ${name}… `); await fn(); console.log('ok'); };
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('codenow-settings', JSON.stringify({ autoFetch: 0 })));
    await page.goto(url);
    const editLine = async (from, to) => {
        await page.locator('.cm-content').first().click();
        await page.keyboard.press('Control+Home');
        await page.keyboard.press('Control+f');
        await page.locator('.cm-search [name=search]').pressSequentially(from);
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        await page.keyboard.type(to);
        await page.keyboard.press('Control+s');
        await page.locator('.tab .dirty').waitFor({ state: 'detached' });
    };
    const commit = async (message) => {
        await page.keyboard.press('Control+k');
        await page.locator('.change', { hasText: 'file.txt' }).waitFor();
        await page.locator('textarea.commit-message').fill(message);
        await page.locator('.commit-box').getByRole('button', { name: 'Commit', exact: true }).click();
        await page.locator('.toast', { hasText: 'Committed' }).waitFor();
    };
    const update = async () => {
        await page.keyboard.press('Control+t');
        await page.getByRole('button', { name: 'Merge', exact: true }).click();
    };

    await step('open the repository', async () => {
        await page.getByRole('button', { name: 'Open folder' }).click();
        await page.locator('dialog input[aria-label="Folder path"]').fill(mine);
        await page.keyboard.press('Enter');
        await page.getByRole('button', { name: 'Open this folder' }).click();
        await page.locator('[data-status-branch]', { hasText: 'main' }).waitFor();
        await page.locator('.tree-row', { hasText: 'file.txt' }).click();
    });
    await step('commit an edit from the commit view', async () => {
        await editLine('three', 'THREE');
        await commit('mine: three');
        assert.equal(git(mine, 'log', '-1', '--format=%s').trim(), 'mine: three');
    });
    await step('update project auto-resolves an adjacent-line conflict', async () => {
        theirsCommit('one\nTWO\nthree\nfour\n', 'theirs: two');
        await update();
        await page.locator('dialog[open]').getByRole('button', { name: 'Continue' }).click();
        await page.waitForFunction(() => !document.querySelector('.commit-view .banner')).catch(async (error) => { console.log(await page.locator('.banner').allInnerTexts(), await page.locator('dialog[open]').allInnerTexts()); throw error; });
        await page.waitForTimeout(500);
        assert.equal(readFileSync(path.join(mine, 'file.txt'), 'utf8'), 'one\nTWO\nTHREE\nfour\n');
        assert.equal(git(mine, 'status', '--porcelain').trim(), '');
        assert.match(git(mine, 'log', '-1', '--format=%P'), / /, 'a merge commit');
    });
    await step('a real conflict: Accept Yours, continue', async () => {
        theirsCommit('one\nTWO\nTHREE\nFOUR-theirs\n', 'theirs: four');
        await editLine('four', 'FOUR-mine');
        await commit('mine: four');
        await update();
        await page.locator('dialog .pick-list li', { hasText: 'file.txt' }).waitFor();
        await page.getByRole('button', { name: 'Accept Yours' }).click();
        await page.locator('dialog[open]').getByRole('button', { name: 'Continue' }).click();
        await page.waitForTimeout(1000);
        assert.match(readFileSync(path.join(mine, 'file.txt'), 'utf8'), /FOUR-mine\n$/);
        assert.equal(git(mine, 'status', '--porcelain').trim(), '');
    });
    await step('push from the push dialog', async () => {
        await page.keyboard.press('Control+Shift+k');
        await page.locator('dialog').getByRole('button', { name: 'Push', exact: true }).click();
        await page.locator('.toast', { hasText: 'Pushed' }).waitFor();
        assert.equal(git(origin, 'rev-parse', 'main').trim(), git(mine, 'rev-parse', 'HEAD').trim());
    });
    await step('the log shows the graph and a new branch checks out', async () => {
        await page.keyboard.press('Alt+9');
        await page.locator('.log-row', { hasText: 'mine: four' }).waitFor();
        assert.ok(await page.locator('.log-row svg line').count() > 3);
        await page.locator('[data-status-branch]').click();
        await page.getByRole('button', { name: '+ New branch…' }).click();
        await page.locator('dialog input').fill('feature/x');
        await page.keyboard.press('Enter');
        await page.locator('[data-status-branch]', { hasText: 'feature/x' }).waitFor();
    });
    assert.deepEqual(errors, []);
    console.log('Git checks passed');
} finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
}
