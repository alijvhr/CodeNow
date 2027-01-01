/* Contract: in-app updates. Windows (NSIS), Linux AppImage and .deb use the signed Tauri updater; Android hands the
   release APK to the system download manager, whose notification opens the installer. The status bar shows an available update; Settings and the welcome screen check and install. */
import { call, native } from './backend.js';
import { $, el, toast } from './ui.js';
import { icon } from './icons.js';

let platform = null;
let installed = '';
let update = null;
let checking = null;
const status = { text: '' };

/** True when release `version` (x.y.z) is newer than `current`. */
export const newer = (version, current) => {
    const parse = (value) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value))?.slice(1).map(Number);
    const [a, b] = [parse(version), parse(current)];
    if (!a || !b) return false;
    const index = a.findIndex((part, i) => part !== b[i]);
    return index >= 0 && a[index] > b[index];
};

const render = () => {
    const button = $('[data-status-update]');
    if (button) {
        button.hidden = !update;
        button.textContent = update ? `Update to ${update.version}` : '';
    }
    document.dispatchEvent(new CustomEvent('updatechange'));
};
const say = (text) => { status.text = text; render(); };

const find = async () => {
    if (platform === 'android') {
        const latest = await call('plugin:apk-update|latest');
        return newer(latest.version, installed) ? latest : null;
    }
    const { check } = await import('@tauri-apps/plugin-updater');
    return check({ timeout: 15000 });
};

/** Checks the latest release; resolves with the update or null. */
export const checkForUpdate = async (quiet = false) => {
    if (!platform) return null;
    if (!quiet) say('Checking for updates…');
    try {
        update = await (checking ??= find().finally(() => { checking = null; }));
        if (!quiet) say(update ? `CodeNow ${update.version} is available.` : 'CodeNow is up to date.');
        else render();
    } catch (error) {
        if (!quiet) say(`Could not check for updates: ${error?.message ?? error}`);
    }
    return update;
};

let installing = false;
/** Downloads and installs the found update; unsaved files are saved first. */
export const installUpdate = async () => {
    if (!update || installing) return;
    const { dirtyDocs, saveAll } = await import('./workbench.js');
    await saveAll();
    if (dirtyDocs().length) { toast('Save or close the files with unsaved changes first.', 'error'); return; }
    installing = true;
    try {
        if (platform === 'android') {
            await call('plugin:apk-update|install', { url: update.url });
            say(`Downloading CodeNow ${update.version}: tap the "CodeNow update" notification when it finishes to install it.`);
            return;
        }
        let total = 0;
        let received = 0;
        await update.downloadAndInstall(({ event, data }) => {
            if (event === 'Started') total = data.contentLength ?? 0;
            if (event === 'Progress') {
                received += data.chunkLength;
                say(`Downloading CodeNow ${update.version}… ${total ? `${Math.round(received * 100 / total)}%` : ''}`);
            }
            if (event === 'Finished') say('Installing the update…');
        }, { timeout: 300000 });
        // The Windows installer closes and restarts CodeNow itself.
        say('Update installed. Restarting CodeNow…');
        const { relaunch } = await import('@tauri-apps/plugin-process');
        await relaunch();
    } catch (error) {
        say(`Could not install the update: ${error?.message ?? error}`);
        toast(status.text, 'error');
    } finally {
        installing = false;
    }
};

/** The welcome screen's update card: hidden in the browser preview; checks, then installs the found update. */
export const welcomeUpdate = () => {
    const title = el('strong');
    const hint = el('span.muted');
    const button = el('button.welcome-vault.welcome-update', { type: 'button', hidden: true, onclick: () => (update ? installUpdate() : checkForUpdate()) },
        icon(update ? 'download' : 'refresh-cw'), el('span', {}, title, hint));
    const draw = () => {
        if (!button.isConnected && button.dataset.shown) { document.removeEventListener('updatechange', draw); return; }
        button.dataset.shown = '';
        button.hidden = !platform;
        button.firstChild.replaceWith(icon(update ? 'download' : 'refresh-cw'));
        title.textContent = update ? `Update to ${update.version}` : 'Check for updates';
        hint.textContent = status.text || `Installed version ${installed}`;
        button.disabled = installing || Boolean(checking);
    };
    document.addEventListener('updatechange', draw);
    draw();
    return button;
};

/** The Updates part of the Settings dialog. */
export const updateSection = () => {
    if (!platform) return null;
    const text = el('p.muted', { role: 'status' });
    const button = el('button.btn', { type: 'button', onclick: () => (update ? installUpdate() : checkForUpdate()) });
    const draw = () => {
        if (!text.isConnected && text.dataset.shown) { document.removeEventListener('updatechange', draw); return; }
        text.dataset.shown = '';
        text.textContent = status.text || `Installed version ${installed}.`;
        button.textContent = update ? `Install ${update.version}` : 'Check for updates';
        button.disabled = installing || Boolean(checking);
    };
    document.addEventListener('updatechange', draw);
    draw();
    return [el('h3', {}, 'Updates'), text, el('div.actions.start', {}, button)];
};

export const startUpdates = async () => {
    if (!native) return;
    platform = await call('update_platform').catch(() => null);
    if (!platform) return;
    installed = await import('@tauri-apps/api/app').then(({ getVersion }) => getVersion()).catch(() => '');
    render();
    $('[data-status-update]')?.addEventListener('click', installUpdate);
    setTimeout(() => checkForUpdate(true), 5000);
};
