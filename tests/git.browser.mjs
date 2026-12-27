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
    const widget = page.locator('[data-branch-widget]');
    const branchMenu = async (branch, item) => {
        await widget.click();
        await page.locator('dialog .branch', { has: page.getByText(branch, { exact: true }) }).click();
        await page.locator('dialog .menu').getByRole('menuitem', { name: item, exact: true }).click();
    };
    const closeTabs = async () => {
        while (await page.locator('.tab').count()) await page.locator('.tab button').first().click();
    };
    const lines = (changes = {}) => Array.from({ length: 40 }, (_, index) => changes[index + 1] ?? `line ${index + 1}`).join('\n') + '\n';

    await step('the branch widget opens the popup with local branches', async () => {
        await closeTabs();
        writeFileSync(path.join(mine, 'long.txt'), lines());
        git(mine, 'add', 'long.txt');
        git(mine, 'commit', '-qm', 'long');
        git(mine, 'checkout', '-q', '-b', 'side');
        writeFileSync(path.join(mine, 'long.txt'), lines({ 2: 'SIDE 2', 30: 'SIDE 30' }));
        writeFileSync(path.join(mine, 'side.txt'), 'side\n');
        git(mine, 'add', '.');
        git(mine, 'commit', '-qm', 'side work');
        git(mine, 'checkout', '-q', 'feature/x');
        await widget.click();
        for (const name of ['feature/x', 'side', 'main', 'origin/main']) await page.locator('dialog .branch', { has: page.getByText(name, { exact: true }) }).waitFor();
        await page.keyboard.press('Escape');
        assert.match(await widget.innerText(), /feature\/x/);
    });
    await step('compare with current lists the files and opens a diff', async () => {
        await branchMenu('side', 'Compare with current');
        await page.locator('.log-details .change-name', { hasText: 'side.txt' }).waitFor();
        await page.locator('.log-details .change-name', { hasText: 'long.txt' }).click();
        await page.locator('.diff-body', { hasText: 'SIDE 2' }).waitFor();
    });
    await step('next/previous difference, unified and collapse toggles', async () => {
        const count = page.locator('.diff-count');
        assert.equal(await count.innerText(), '2 differences');
        await page.keyboard.press('F7');
        assert.equal(await count.innerText(), '2 of 2 differences');
        await page.keyboard.press('Shift+F7');
        assert.equal(await count.innerText(), '1 of 2 differences');
        assert.equal(await page.locator('.cm-mergeView').count(), 1);
        await page.getByRole('button', { name: 'Unified' }).click();
        assert.equal(await page.locator('.cm-mergeView').count(), 0);
        await page.locator('.diff-body .cm-deletedChunk').first().waitFor();
        assert.ok(await page.locator('.cm-collapsedLines').count() > 0);
        await page.getByRole('button', { name: 'Collapse unchanged' }).click();
        assert.equal(await page.locator('.cm-collapsedLines').count(), 0);
        await page.getByRole('button', { name: 'Collapse unchanged' }).click();
        await page.getByRole('button', { name: 'Unified' }).click();
        await closeTabs();
    });
    await step('editing "Your version" saves the file', async () => {
        await branchMenu('side', 'Show diff with working tree');
        await page.locator('.log-details .commit-meta', { hasText: 'working tree' }).waitFor();
        await page.locator('.log-details .change-name', { hasText: 'long.txt' }).click();
        const mineSide = page.locator('.cm-merge-b .cm-content');
        await mineSide.locator('.cm-line', { hasText: 'line 2' }).first().click();
        await page.keyboard.press('End');
        await page.keyboard.type(' edited');
        await page.locator('.tab .dirty').waitFor();
        await page.keyboard.press('Control+s');
        await page.locator('.tab .dirty').waitFor({ state: 'detached' });
        assert.match(readFileSync(path.join(mine, 'long.txt'), 'utf8'), /^line 1\nline 2 edited\n/);
        await closeTabs();
    });
    await step('smart checkout keeps local changes', async () => {
        await branchMenu('side', 'Checkout');
        await page.locator('dialog').getByRole('button', { name: 'Smart checkout' }).click();
        await widget.filter({ hasText: 'side' }).waitFor();
        // The local edit on line 2 clashes with SIDE 2, so it comes back as a conflict to resolve.
        await page.locator('dialog .pick-list li', { hasText: 'long.txt' }).waitFor();
        await page.getByRole('button', { name: 'Accept Theirs' }).click();
        await page.locator('dialog[open]').waitFor({ state: 'detached' });
        await page.waitForTimeout(500);
        assert.match(readFileSync(path.join(mine, 'long.txt'), 'utf8'), /line 2 edited/);
        git(mine, 'checkout', '-q', 'HEAD', '--', 'long.txt');
        git(mine, 'stash', 'clear');
    });
    await step('merge into current and pull a remote branch using rebase', async () => {
        await branchMenu('feature/x', 'Checkout');
        await widget.filter({ hasText: 'feature/x' }).waitFor();
        await branchMenu('side', 'Merge into feature/x');
        await page.locator('.toast', { hasText: 'Merge: done.' }).waitFor();
        assert.equal(readFileSync(path.join(mine, 'side.txt'), 'utf8'), 'side\n');
        git(theirs, 'pull', '-q', '--no-rebase', 'origin', 'main');
        writeFileSync(path.join(theirs, 'pulled.txt'), 'pulled\n');
        git(theirs, 'add', '.');
        git(theirs, 'commit', '-qm', 'theirs: pulled');
        git(theirs, 'push', '-q', 'origin', 'HEAD:main');
        await branchMenu('origin/main', 'Pull into feature/x using rebase');
        await page.locator('.toast', { hasText: 'Pull: done.' }).waitFor();
        assert.equal(readFileSync(path.join(mine, 'pulled.txt'), 'utf8'), 'pulled\n');
    });
    await step('compare two files and compare with the clipboard from the tree', async () => {
        await page.keyboard.press('Alt+1');
        if (!await page.locator('.tree-row', { hasText: 'side.txt' }).isVisible()) await page.keyboard.press('Alt+1');
        await page.locator('.tree-row', { hasText: 'side.txt' }).click();
        await page.locator('.tree-row', { hasText: 'pulled.txt' }).click({ modifiers: ['Control'] });
        await page.locator('.tree-row', { hasText: 'pulled.txt' }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Compare files' }).click();
        await page.locator('.tab', { hasText: 'side.txt ↔ pulled.txt' }).waitFor();
        await page.locator('.tree-row', { hasText: 'side.txt' }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Compare with clipboard' }).click();
        await page.locator('dialog textarea').fill('clip\n');
        await page.locator('dialog').getByRole('button', { name: 'OK' }).click();
        await page.locator('.tab', { hasText: 'side.txt ↔ clipboard' }).waitFor();
    });
    assert.deepEqual(errors, []);
    console.log('Git checks passed');
} finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
}
