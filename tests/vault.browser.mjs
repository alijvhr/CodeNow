// The vault shared with ControlNow, against a real ControlNow sync server: `npx vite` running, then
// `node tests/vault.browser.mjs [url]`. CONTROLNOW_BACKEND names ControlNow's `backend/` (default /var/www/controlnow/backend).
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT ?? '/usr/lib/node_modules/playwright');
const url = process.argv[2] ?? 'http://localhost:5173';
const backend = process.env.CONTROLNOW_BACKEND ?? '/var/www/controlnow/backend';
const step = async (name, fn) => { process.stdout.write(`- ${name}… `); await fn(); console.log('ok'); };

const data = mkdtempSync(join(tmpdir(), 'codenow-vault-'));
const port = 4400 + Math.floor(Math.random() * 90);
const server = `http://127.0.0.1:${port}`;
const env = { ...process.env, CONTROLNOW_DATA: data, CONTROLNOW_PORT: String(port), CONTROLNOW_CLIENT_ORIGINS: new URL(url).origin };
assert.equal(spawnSync('node', ['vault.mjs'], { cwd: backend, env, input: 'vault-password-for-tests\n' }).status, 0, 'vault initialized');
const sync = spawn('node', ['server.mjs'], { cwd: backend, env, stdio: 'ignore' });
const api = async (path, method = 'GET', body, token) => {
    const response = await fetch(`${server}/api/${path}`, { method, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    return response.json();
};
const browser = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME ?? '/opt/google/chrome/chrome' });
const errors = [];

try {
    for (let i = 0; i < 50 && !(await fetch(`${server}/health`).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 100));
    // ControlNow's side: a server with a named key.
    const { token } = await api('login', 'POST', { password: 'vault-password-for-tests' });
    const keyId = crypto.randomUUID();
    const fingerprint = 'SHA256:' + 'A'.repeat(43);
    await api('profiles', 'PUT', {
        revision: 0,
        sshKeys: [{ id: keyId, name: 'Deploy key', secret: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----' }],
        profiles: [{ id: crypto.randomUUID(), name: 'From ControlNow', host: 'cn.example.com', port: 22, username: 'deploy', fingerprint, auth: 'key', secret: '', keyId, persistent: true }],
    }, token);

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(url);
    await step('a connection saved by CodeNow 1.1 moves into the vault', async () => {
        await page.evaluate(() => new Promise((resolve, reject) => {
            const request = indexedDB.open('codenow', 1);
            request.onupgradeneeded = () => request.result.createObjectStore('vault');
            request.onsuccess = async () => {
                const database = request.result;
                const read = (name) => new Promise((done) => { const get = database.transaction('vault').objectStore('vault').get(name); get.onsuccess = () => done(get.result); });
                // CodeNow 1.1 made the key with its first saved connection.
                let key = await read('key');
                if (!key) {
                    key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
                    await new Promise((done) => { const put = database.transaction('vault', 'readwrite'); put.objectStore('vault').put(key, 'key'); put.oncomplete = done; });
                }
                const iv = crypto.getRandomValues(new Uint8Array(12));
                const old = [{ id: crypto.randomUUID(), name: 'Old box', host: 'old.example.com', port: 22, username: 'root', auth: 'password', secret: 'pw', passphrase: '', fingerprint: 'SHA256:' + 'B'.repeat(43) }];
                const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(old)));
                const transaction = database.transaction('vault', 'readwrite');
                transaction.objectStore('vault').put({ iv, data: encrypted }, 'connections');
                transaction.oncomplete = () => { database.close(); resolve(); };
                transaction.onabort = () => reject(transaction.error);
            };
        }));
        await page.reload();
        await page.locator('.welcome-servers', { hasText: 'Old box' }).waitFor();
    });
    await step('the welcome screen filters recent projects and Enter opens the first match', async () => {
        await page.evaluate(() => localStorage.setItem('codenow-projects', JSON.stringify(['alpha', 'beta', 'gamma', 'delta', 'demo']
            .map((name, i) => ({ id: String(i), name, kind: 'local', root: name === 'demo' ? '/demo' : `/work/${name}`, opened: Date.now() - i * 60000 })))));
        await page.reload();
        await page.locator('.welcome-search').fill('dem');
        assert.equal(await page.locator('.project-card').count(), 1);
        await page.locator('.welcome-search').press('Enter');
        await page.locator('.tree-row', { hasText: 'src' }).waitFor();
        await page.evaluate(() => localStorage.removeItem('codenow-last-project'));
        await page.reload();
    });
    await step('sign in to the vault: ControlNow servers appear', async () => {
        await page.locator('.welcome-vault').click();
        await page.locator('dialog input[name="server"]').fill(server);
        await page.locator('dialog input[name="password"]').fill('vault-password-for-tests');
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.locator('.welcome-servers', { hasText: 'From ControlNow' }).waitFor();
        await page.locator('.welcome-vault', { hasText: 'Synced' }).waitFor();
    });
    await step('the old and a new CodeNow connection reach the vault', async () => {
        await page.getByRole('button', { name: '+ New connection' }).click();
        await page.locator('dialog input[name="name"]').fill('From CodeNow');
        await page.locator('dialog input[name="host"]').fill('code.example.com');
        await page.locator('dialog select[name="keyId"]').selectOption({ label: 'Deploy key' });
        await page.getByRole('button', { name: 'Connect', exact: true }).click();
        await page.getByRole('button', { name: 'Trust', exact: true }).click();
        await page.locator('.welcome-servers', { hasText: 'From CodeNow' }).waitFor();
        let remote;
        for (let i = 0; i < 50; i++) {
            remote = await api('profiles', 'GET', undefined, token);
            if (remote.profiles.length === 3) break;
            await new Promise((r) => setTimeout(r, 100));
        }
        assert.deepEqual(remote.profiles.map((profile) => profile.name), ['From CodeNow', 'From ControlNow', 'Old box']);
        const made = remote.profiles.find((profile) => profile.name === 'From CodeNow');
        assert.equal(made.keyId, keyId);
        assert.equal(made.secret, '');
        assert.equal(remote.profiles.find((profile) => profile.name === 'From ControlNow').persistent, true, 'ControlNow fields survive');
    });
    await step('a change made in ControlNow arrives, and a deletion in CodeNow reaches the vault', async () => {
        const current = await api('profiles', 'GET', undefined, token);
        const profiles = current.profiles.map((profile) => (profile.name === 'From ControlNow' ? { ...profile, name: 'Renamed in ControlNow' } : profile));
        await api('profiles', 'PUT', { revision: current.revision, profiles, sshKeys: current.sshKeys }, token);
        await page.locator('.welcome-vault').click();
        await page.getByRole('button', { name: 'Sync now', exact: true }).click();
        await page.locator('.welcome-servers', { hasText: 'Renamed in ControlNow' }).waitFor();
        await page.getByRole('button', { name: 'Delete Old box' }).click();
        await page.getByRole('button', { name: 'Delete', exact: true }).click();
        await page.locator('.welcome-servers', { hasText: 'Old box' }).waitFor({ state: 'detached' });
        let names;
        for (let i = 0; i < 50; i++) {
            names = (await api('profiles', 'GET', undefined, token)).profiles.map((profile) => profile.name);
            if (!names.includes('Old box')) break;
            await new Promise((r) => setTimeout(r, 100));
        }
        assert.deepEqual(names, ['From CodeNow', 'Renamed in ControlNow']);
    });
    await step('sign out keeps the connections on this device', async () => {
        await page.locator('.welcome-vault').click();
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await page.locator('.welcome-vault', { hasText: 'this device only' }).waitFor();
        await page.reload();
        await page.locator('.welcome-servers', { hasText: 'From CodeNow' }).waitFor();
    });
    assert.deepEqual(errors, []);
    console.log('vault checks passed');
} finally {
    await browser.close();
    sync.kill();
    rmSync(data, { recursive: true, force: true });
}
