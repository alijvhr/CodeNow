/* Contract: projects (local folders or folders on SSH hosts, agentless), SSH connections from the vault shared with ControlNow
   (host-key pinning, named keys, two-way sync), the welcome screen, folder pickers (the system dialog for local folders on
   desktop) and clone. */
import { fs, run, ssh, targetOf, join, parentOf, baseName, native } from './backend.js';
import { app } from './state.js';
import { el, emit, modal, askText, confirmAction, toast, busy, iconButton } from './ui.js';
import { icon } from './icons.js';
import { welcomeUpdate } from './updates.js';
import { moveOldConnections, resolveSshKey, vault } from './vault.js';
import { closeAll } from './workbench.js';

const key = 'codenow-projects';
let connections = [];
let sshKeys = [];
let sync = { status: 'Local only', signedIn: false, server: '' };
let welcome;

export const projects = () => { try { return JSON.parse(localStorage.getItem(key) ?? '[]'); } catch { return []; } };
const saveProjects = (list) => localStorage.setItem(key, JSON.stringify(list));
const uid = () => crypto.randomUUID();
/** The project's connection with its named key filled in. */
export const connectionOf = (project) => resolveSshKey(connections.find((item) => item.id === project.connectionId), sshKeys);
const field = (label, input) => el('label.field', {}, el('span', {}, label), input);

export const loadAll = async () => {
    vault.events.addEventListener('change', ({ detail }) => {
        connections = detail.profiles;
        sshKeys = detail.sshKeys;
        sync = { ...sync, status: detail.status, signedIn: detail.signedIn };
        if (welcome && !welcome.hidden) renderWelcome();
    });
    await moveOldConnections().catch((error) => toast(`Could not move the saved connections: ${error?.message ?? error}`, 'error'));
    sync.server = await vault.initialize().catch((error) => { toast(`Could not read saved connections: ${error?.message ?? error}`, 'error'); return ''; });
    vault.refresh().catch(() => {});
    addEventListener('focus', () => { if (sync.signedIn) vault.refresh().catch(() => {}); });
};

/** Opens `project`, closing the current one (asking about unsaved files). */
export const openProject = async (project) => {
    if (app.project && !(await closeAll())) return false;
    const connection = project.kind === 'ssh' ? connectionOf(project) : null;
    if (project.kind === 'ssh' && !connection) { toast('The SSH connection of this project was removed.', 'error'); return false; }
    if (connection?.missingKey) { toast(`The SSH key of ${connection.name} was removed from the vault. Edit the connection.`, 'error'); return false; }
    const target = targetOf(project, connection);
    const ok = await busy(`Opening ${project.name}`, async () => { await fs.list(target, project.root); return true; });
    if (!ok) return false;
    Object.assign(app, { project, connection, target, root: project.root.replace(/[\\/]+$/, '') || '/' });
    saveProjects([{ ...project, opened: Date.now() }, ...projects().filter((item) => item.id !== project.id)]);
    localStorage.setItem('codenow-last-project', project.id);
    welcome.hidden = true;
    document.title = `${project.name} – CodeNow`;
    emit('project', project);
    return true;
};

const addProject = async (kind, root, connectionId, name = baseName(root) || root) => {
    const existing = projects().find((item) => item.kind === kind && item.root === root && item.connectionId === connectionId);
    return openProject(existing ?? { id: uid(), name, kind, root, connectionId });
};

// Android's folder dialog returns content URIs, which the app's file access cannot open, so it keeps the in-app browser.
const systemDialog = () => native && !/Android/i.test(navigator.userAgent);

/** Browses folders on `target` (the system dialog for this desktop); resolves with the chosen absolute path. */
export const pickFolder = async (target, title = 'Select folder', start) => {
    if (target.kind === 'local' && systemDialog()) {
        const { open } = await import('@tauri-apps/plugin-dialog');
        return (await open({ directory: true, title, defaultPath: start }).catch((error) => { toast(String(error), 'error'); return null; })) ?? undefined;
    }
    let current = start ?? await fs.home(target).catch(() => '/');
    return modal(title, (close) => {
        const input = el('input.in', { value: current, 'aria-label': 'Folder path', spellcheck: 'false' });
        const list = el('ul.folder-list', { role: 'listbox', 'aria-label': 'Folders' });
        const go = async (path) => {
            try {
                const entries = await fs.list(target, path);
                current = path;
                input.value = path;
                list.replaceChildren(...entries.filter((entry) => entry.type === 'directory').map((entry) => el('li', {},
                    el('button.folder', { type: 'button', onclick: () => go(join(path, entry.name)) }, icon('folder'), el('span', {}, entry.name)))));
                if (!list.children.length) list.append(el('li.muted', {}, 'No sub-folders'));
            } catch (error) {
                toast(String(error?.message ?? error), 'error');
            }
        };
        go(current);
        return el('div.modal-body', {},
            el('form.find-row', { onsubmit: (event) => { event.preventDefault(); go(input.value.trim()); } },
                iconButton('arrow-up', 'Parent folder', () => go(parentOf(current))), input, el('button.btn', { type: 'submit' }, 'Go')),
            list,
            el('div.actions', {},
                el('button.btn', { type: 'button', onclick: async () => {
                    const name = await askText('New folder', { label: 'Folder name' });
                    if (name && !/[\\/]/.test(name)) { await fs.create(target, join(current, name), true).catch((error) => toast(String(error), 'error')); go(join(current, name)); }
                } }, 'New folder'),
                el('button.btn', { type: 'button', onclick: () => close(undefined) }, 'Cancel'),
                el('button.btn.pri', { type: 'button', onclick: () => close(current) }, 'Open this folder')));
    }, { wide: true });
};

/** Creates or edits an SSH connection in the vault, approving the host key on first use. */
export const editConnection = async (existing) => {
    const result = await modal(existing ? 'Edit SSH connection' : 'New SSH connection', (close) => {
        const value = existing ?? { name: '', host: '', port: 22, username: 'root', auth: 'key', secret: '', passphrase: '' };
        // The sync server's limits, so a connection made here never stops the vault from syncing.
        const form = el('form.modal-body.grid-form', { onsubmit: (event) => { event.preventDefault(); close(Object.fromEntries(new FormData(form))); } },
            field('Name', el('input.in', { name: 'name', value: value.name, placeholder: 'my server', maxlength: '100' })),
            field('Host', el('input.in', { name: 'host', value: value.host, required: true, maxlength: '253', placeholder: 'example.com or 10.0.0.2', spellcheck: 'false', autocapitalize: 'off' })),
            field('Port', el('input.in', { name: 'port', type: 'number', min: '1', max: '65535', value: String(value.port) })),
            field('User', el('input.in', { name: 'username', value: value.username, required: true, pattern: '[a-zA-Z0-9_][a-zA-Z0-9_.@\\-]{0,63}', autocapitalize: 'off', spellcheck: 'false' })),
            field('Authentication', el('select.in', { name: 'auth' }, [['key', 'Private key (or SSH agent / ~/.ssh keys if empty)'], ['password', 'Password']].map(([option, label]) =>
                el('option', { value: option, selected: value.auth === option }, label)))),
            sshKeys.length ? field('Saved SSH key', el('select.in', { name: 'keyId' }, [['', 'None: use the key or password below'], ...sshKeys.map((item) => [item.id, item.name])].map(([option, label]) =>
                el('option', { value: option, selected: (value.keyId ?? '') === option }, label)))) : null,
            field('Password or private key', el('textarea.in', { name: 'secret', rows: 4, spellcheck: 'false', placeholder: '-----BEGIN OPENSSH PRIVATE KEY----- … (leave empty to use the agent)' })),
            field('Key passphrase', el('input.in', { name: 'passphrase', type: 'password', value: value.passphrase ?? '' })),
            el('p.muted', {}, sync.signedIn ? 'Saved encrypted in the vault and synced to your other devices and ControlNow.' : 'Saved encrypted on this device. Sign in to the vault to sync it with ControlNow.'),
            el('p.muted', {}, 'Remote projects need only SSH (and git on the server for Git features): nothing is installed there.'),
            el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => close(undefined) }, 'Cancel'), el('button.btn.pri', { type: 'submit' }, 'Connect')));
        form.secret.value = value.secret ?? '';
        return form;
    });
    if (!result) return null;
    const connection = { ...existing, ...result, id: existing?.id ?? uid(), port: Number(result.port) || 22, name: result.name.trim() || `${result.username}@${result.host}`.slice(0, 100) };
    if (connection.keyId) Object.assign(connection, { auth: 'key', secret: '', passphrase: '' });
    else delete connection.keyId;
    if (!existing || existing.host !== connection.host || existing.port !== connection.port || !existing.fingerprint) {
        const fingerprint = await busy('Reading host key', () => ssh.fingerprint(connection.host, connection.port));
        if (!fingerprint) return null;
        const changed = existing?.fingerprint && existing.fingerprint !== fingerprint;
        if (!(await confirmAction(changed ? 'Host key changed!' : 'Trust this host?',
            `${connection.host}:${connection.port} presents the key ${fingerprint}.${changed ? ` It was ${existing.fingerprint}. Continue only if you expected this change.` : ' Compare it with the server (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub).'}`,
            'Trust', changed))) return null;
        connection.fingerprint = fingerprint;
    }
    if (!(await busy('Saving the connection', async () => { await vault.changeProfile(connection.id, connection); return true; }))) return null;
    await ssh.forget(connection.id).catch(() => {});
    return connection;
};

const deleteConnection = async (connection) => {
    const synced = sync.signedIn ? ' It is also removed from the vault, so from your other devices and ControlNow.' : '';
    if (!(await confirmAction('Delete connection', `Delete ${connection.name}? Its projects stay in the list but cannot open.${synced}`, 'Delete', true))) return false;
    return Boolean(await busy('Deleting the connection', async () => { await vault.changeProfile(connection.id, null); return true; }));
};

/** Signs in to, syncs with or signs out of the ControlNow sync server. */
const vaultDialog = () => modal('Vault', (close) => {
    const server = el('input.in', { name: 'server', type: 'url', required: true, value: sync.server, placeholder: 'https://vault.example.com', spellcheck: 'false', autocapitalize: 'off', readonly: sync.signedIn });
    const password = el('input.in', { name: 'password', type: 'password', required: true, autocomplete: 'current-password' });
    const signIn = async (event) => {
        event.preventDefault();
        const ok = await busy('Signing in to the vault', async () => { await vault.signIn(server.value.trim(), password.value); return true; });
        if (ok) { sync.server = new URL(server.value.trim()).origin; toast('Signed in: connections sync with the vault.'); close(true); }
    };
    return el('form.modal-body.grid-form', { onsubmit: signIn },
        el('p.muted', {}, sync.signedIn
            ? `${sync.status}. Servers and SSH keys sync both ways with every CodeNow and ControlNow signed in to this vault.`
            : 'Sign in to your ControlNow sync server to use the same servers and SSH keys as ControlNow. Changes sync both ways; without an account they stay on this device.'),
        field('Sync server', server),
        sync.signedIn ? null : field('Vault password', password),
        el('div.actions', {}, sync.signedIn
            ? [el('button.btn', { type: 'button', onclick: async () => { await vault.signOut(); toast('Signed out: connections stay on this device.'); close(true); } }, icon('log-out'), ' Sign out'),
                el('button.btn.pri', { type: 'button', onclick: async () => { if (await busy('Syncing', async () => { await vault.refresh(); return true; })) close(true); } }, icon('refresh-cw'), ' Sync now')]
            : [el('button.btn', { type: 'button', onclick: () => close(undefined) }, 'Cancel'), el('button.btn.pri', { type: 'submit' }, icon('log-in'), ' Sign in')]));
});

const connectionRow = (connection, onPick, done = () => {}) => el('li', {},
    el('button.folder', { type: 'button', onclick: () => onPick(connection) }, icon('server'),
        el('span', {}, connection.name), el('span.muted', {}, ` ${connection.username}@${connection.host}:${connection.port}`)),
    el('div.actions', {},
        iconButton('pencil', `Edit ${connection.name}`, () => { done(); editConnection(connection); }),
        iconButton('trash-2', `Delete ${connection.name}`, () => { done(); deleteConnection(connection); })));

const chooseConnection = () => modal('SSH connection', (close) => el('div.modal-body', {},
    el('ul.pick-list', {}, connections.map((connection) => connectionRow(connection, close, () => close(undefined)))),
    connections.length ? null : el('p.muted', {}, 'No saved connections yet. Sign in to the vault to use your ControlNow servers.'),
    el('div.actions', {},
        el('button.btn', { type: 'button', onclick: () => { close(undefined); vaultDialog(); } }, icon('cloud'), ' Vault'),
        el('button.btn.pri', { type: 'button', onclick: async () => close(await editConnection()) }, '+ New connection'))));

const openLocal = async () => {
    const path = await pickFolder({ kind: 'local' }, 'Open folder');
    if (path) addProject('local', path);
};

const openOn = async (connection) => {
    if (!connection) return;
    const resolved = resolveSshKey(connection, sshKeys);
    if (resolved.missingKey) return toast(`The SSH key of ${connection.name} was removed from the vault. Edit the connection.`, 'error');
    const target = targetOf({ kind: 'ssh' }, resolved);
    const path = await pickFolder(target, `Open folder on ${connection.name}`);
    if (path) addProject('ssh', path, connection.id, `${baseName(path) || path} @ ${connection.name}`);
};
const openRemote = async () => openOn(await chooseConnection());

const clone = async () => {
    const url = await askText('Clone repository', { label: 'Repository URL', placeholder: 'https://github.com/user/repo.git or git@host:user/repo.git' });
    if (!url?.trim()) return;
    const where = await modal('Clone to', (close) => el('div.modal-body', {}, el('div.actions', {},
        el('button.btn', { type: 'button', onclick: () => close({ kind: 'local' }) }, 'This device'),
        ...connections.map((connection) => el('button.btn', { type: 'button', onclick: () => close({ kind: 'ssh', connection: resolveSshKey(connection, sshKeys) }) }, connection.name)))));
    if (!where) return;
    const target = targetOf(where, where.connection);
    const parent = await pickFolder(target, 'Parent folder for the clone');
    if (!parent) return;
    const name = baseName(url.trim().replace(/\.git$/, '').replace(/[:/]+$/, '')).replace(/[^\w.-]/g, '') || 'repository';
    const result = await busy('Cloning', () => run(target, parent, ['git', 'clone', '--', url.trim(), name], { seconds: 1800 }));
    if (!result) return;
    if (result.code !== 0) return toast(`Clone failed: ${result.stderr.trim()}`, 'error');
    addProject(where.kind, join(parent, name), where.connection?.id);
};

/** "5 min ago" for a project's last opening. */
export const ago = (time, now = Date.now()) => {
    if (!time) return '';
    const minutes = Math.round((now - time) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
    const days = Math.round(minutes / 1440);
    return days < 30 ? `${days} d ago` : new Date(time).toLocaleDateString();
};

let query = '';
export const renderWelcome = () => {
    const where = (project) => (project.kind === 'ssh' ? `${connectionOf(project)?.name ?? 'missing connection'}: ${project.root}` : project.root);
    const card = (project) => el('li.project-card', {},
        el('button.project-open', { type: 'button', onclick: () => openProject(project) }, icon(project.kind === 'ssh' ? 'server' : 'folder'),
            el('span', {}, el('strong', {}, project.name), el('span.muted', {}, where(project))),
            el('span.project-time.muted', {}, ago(project.opened))),
        iconButton('pencil', `Rename ${project.name}`, async () => {
            const name = await askText('Rename project', { value: project.name });
            if (name) { saveProjects(projects().map((item) => (item.id === project.id ? { ...item, name } : item))); renderWelcome(); }
        }),
        iconButton('x', `Remove ${project.name} from the list`, () => { saveProjects(projects().filter((item) => item.id !== project.id)); renderWelcome(); }));
    const all = projects();
    const matches = () => {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        return all.filter((project) => words.every((word) => `${project.name} ${where(project)}`.toLowerCase().includes(word)));
    };
    const recent = el('div.welcome-projects');
    const drawProjects = () => {
        const list = matches();
        recent.replaceChildren(list.length ? el('ul.project-list', {}, list.map(card))
            : el('p.muted.welcome-empty', {}, all.length ? 'No project matches.' : 'No projects yet. Open a folder on this device, on an SSH host, or clone a repository.'));
    };
    const search = el('input.in.welcome-search', { type: 'search', value: query, placeholder: 'Search projects', 'aria-label': 'Search projects', spellcheck: 'false',
        oninput: () => { query = search.value; drawProjects(); },
        onkeydown: (event) => {
            if (event.key === 'Enter' && matches()[0]) { event.preventDefault(); openProject(matches()[0]); }
            if (event.key === 'ArrowDown') { event.preventDefault(); recent.querySelector('.project-open')?.focus(); }
        } });
    recent.addEventListener('keydown', (event) => {
        const buttons = [...recent.querySelectorAll('.project-open')];
        const index = buttons.indexOf(event.target);
        if (index < 0 || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        (buttons[index + (event.key === 'ArrowDown' ? 1 : -1)] ?? (event.key === 'ArrowUp' && search.isConnected ? search : null))?.focus();
    });
    drawProjects();
    const action = (name, label, hint, run, primary = false) => el(`button.welcome-action${primary ? '.pri' : ''}`, { type: 'button', onclick: run },
        icon(name), el('span', {}, el('strong', {}, label), el('span.muted', {}, hint)));
    welcome.replaceChildren(el('div.welcome-inner', {},
        el('aside.welcome-side', {},
            el('header.welcome-head', {}, el('img', { src: '/logo.svg', alt: '', width: 42 }), el('h1', {}, 'CodeNow'),
                app.project ? iconButton('x', 'Back to project', () => { welcome.hidden = true; }) : null,
                el('p.muted', {}, 'Local and SSH projects, JetBrains keys, built-in Git.')),
            el('nav.welcome-actions', { 'aria-label': 'Start' },
                action('folder-open', 'Open folder', 'A folder on this device', openLocal, true),
                action('server', 'Open on SSH host', 'Nothing is installed on the server', openRemote),
                action('git-branch', 'Clone repository', 'Here or on an SSH host', clone)),
            welcomeUpdate(),
            el('button.welcome-vault', { type: 'button', onclick: vaultDialog, title: sync.signedIn ? sync.server : 'Sign in to sync with ControlNow' },
                icon(sync.signedIn ? 'cloud' : 'lock'),
                el('span', {}, el('strong', {}, sync.signedIn ? 'Vault' : 'Vault: this device only'),
                    el('span.muted', {}, sync.signedIn ? `${sync.status} · ${sync.server.replace(/^https?:\/\//, '')}` : 'Sign in to share servers with ControlNow')))),
        el('main.welcome-main', {},
            native ? null : el('p.banner', {}, 'Browser preview: files live in memory; SSH, terminals and Git need the CodeNow app.'),
            el('div.welcome-title', {}, el('h2', {}, 'Recent projects'), all.length > 4 ? search : null),
            recent,
            el('div.welcome-title', {}, el('h2', {}, 'SSH servers'),
                el('button.btn', { type: 'button', onclick: () => editConnection() }, '+ New connection')),
            connections.length ? el('ul.pick-list.welcome-servers', {}, connections.map((connection) => connectionRow(connection, openOn)))
                : el('p.muted.welcome-empty', {}, 'No servers yet. Add one, or sign in to the vault to use your ControlNow servers.'))));
};

export const showWelcome = () => { renderWelcome(); welcome.hidden = false; (welcome.querySelector('.welcome-search') ?? welcome.querySelector('.welcome-action'))?.focus(); };

export const mountProjects = async (container) => {
    welcome = container;
    await loadAll();
    renderWelcome();
    const last = projects().find((item) => item.id === localStorage.getItem('codenow-last-project'));
    if (last && !(await openProject(last))) showWelcome();
    if (!last) showWelcome();
};
