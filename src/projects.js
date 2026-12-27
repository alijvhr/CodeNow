/* Contract: projects (local folders or folders on SSH hosts, agentless), saved SSH connections with host-key pinning, the welcome screen, folder picker and clone. */
import { fs, run, ssh, targetOf, join, parentOf, baseName, native } from './backend.js';
import { app } from './state.js';
import { el, emit, modal, askText, confirmAction, toast, busy, iconButton } from './ui.js';
import { icon } from './icons.js';
import { loadConnections, saveConnections } from './vault.js';
import { closeAll } from './workbench.js';

const key = 'codenow-projects';
let connections = [];
let welcome;

export const projects = () => { try { return JSON.parse(localStorage.getItem(key) ?? '[]'); } catch { return []; } };
const saveProjects = (list) => localStorage.setItem(key, JSON.stringify(list));
const uid = () => crypto.randomUUID();
export const connectionOf = (project) => connections.find((item) => item.id === project.connectionId);

export const loadAll = async () => {
    connections = await loadConnections().catch((error) => { toast(`Could not read saved connections: ${error?.message ?? error}`, 'error'); return []; });
};

/** Opens `project`, closing the current one (asking about unsaved files). */
export const openProject = async (project) => {
    if (app.project && !(await closeAll())) return false;
    const connection = project.kind === 'ssh' ? connectionOf(project) : null;
    if (project.kind === 'ssh' && !connection) { toast('The SSH connection of this project was removed.', 'error'); return false; }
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

/** Browses folders on `target`; resolves with the chosen absolute path. */
export const pickFolder = async (target, title = 'Select folder', start) => {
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

/** Creates or edits an SSH connection, approving the host key on first use. */
export const editConnection = async (existing) => {
    const result = await modal(existing ? 'Edit SSH connection' : 'New SSH connection', (close) => {
        const value = existing ?? { name: '', host: '', port: 22, username: 'root', auth: 'key', secret: '', passphrase: '' };
        const field = (label, input) => el('label.field', {}, el('span', {}, label), input);
        const form = el('form.modal-body.grid-form', { onsubmit: (event) => { event.preventDefault(); close(Object.fromEntries(new FormData(form))); } },
            field('Name', el('input.in', { name: 'name', value: value.name, placeholder: 'my server' })),
            field('Host', el('input.in', { name: 'host', value: value.host, required: true, placeholder: 'example.com or 10.0.0.2', spellcheck: 'false', autocapitalize: 'off' })),
            field('Port', el('input.in', { name: 'port', type: 'number', min: '1', max: '65535', value: String(value.port) })),
            field('User', el('input.in', { name: 'username', value: value.username, required: true, autocapitalize: 'off', spellcheck: 'false' })),
            field('Authentication', el('select.in', { name: 'auth' }, [['key', 'Private key (or SSH agent / ~/.ssh keys if empty)'], ['password', 'Password']].map(([option, label]) =>
                el('option', { value: option, selected: value.auth === option }, label)))),
            field('Password or private key', el('textarea.in', { name: 'secret', rows: 4, spellcheck: 'false', placeholder: '-----BEGIN OPENSSH PRIVATE KEY----- … (leave empty to use the agent)' })),
            field('Key passphrase', el('input.in', { name: 'passphrase', type: 'password', value: value.passphrase ?? '' })),
            el('p.muted', {}, 'Connections are encrypted on this device. Remote projects need only SSH (and git on the server for Git features): nothing is installed there.'),
            el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => close(undefined) }, 'Cancel'), el('button.btn.pri', { type: 'submit' }, 'Connect')));
        form.secret.value = value.secret ?? '';
        return form;
    });
    if (!result) return null;
    const connection = { ...existing, ...result, id: existing?.id ?? uid(), port: Number(result.port) || 22, name: result.name || `${result.username}@${result.host}` };
    if (!existing || existing.host !== connection.host || existing.port !== connection.port || !existing.fingerprint) {
        const fingerprint = await busy('Reading host key', () => ssh.fingerprint(connection.host, connection.port));
        if (!fingerprint) return null;
        const changed = existing?.fingerprint && existing.fingerprint !== fingerprint;
        if (!(await confirmAction(changed ? 'Host key changed!' : 'Trust this host?',
            `${connection.host}:${connection.port} presents the key ${fingerprint}.${changed ? ` It was ${existing.fingerprint}. Continue only if you expected this change.` : ' Compare it with the server (ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub).'}`,
            'Trust', changed))) return null;
        connection.fingerprint = fingerprint;
    }
    connections = [...connections.filter((item) => item.id !== connection.id), connection];
    await saveConnections(connections);
    await ssh.forget(connection.id).catch(() => {});
    return connection;
};

const chooseConnection = () => modal('SSH connection', (close) => el('div.modal-body', {},
    el('ul.pick-list', {}, connections.map((connection) => el('li', {},
        el('button.folder', { type: 'button', onclick: () => close(connection) }, icon('server'), el('span', {}, connection.name), el('span.muted', {}, ` ${connection.username}@${connection.host}:${connection.port}`)),
        el('div.actions', {},
            iconButton('pencil', 'Edit', async () => { close(undefined); await editConnection(connection); renderWelcome(); }),
            iconButton('trash-2', 'Delete', async () => {
                if (!(await confirmAction('Delete connection', `Delete ${connection.name}? Its projects stay in the list but cannot open.`, 'Delete', true))) return;
                connections = connections.filter((item) => item !== connection);
                await saveConnections(connections);
                close(undefined);
                renderWelcome();
            }))))),
    connections.length ? null : el('p.muted', {}, 'No saved connections yet.'),
    el('div.actions', {}, el('button.btn.pri', { type: 'button', onclick: async () => close(await editConnection()) }, '+ New connection'))));

const openLocal = async () => {
    const path = await pickFolder({ kind: 'local' }, 'Open folder');
    if (path) addProject('local', path);
};

const openRemote = async () => {
    const connection = await chooseConnection();
    if (!connection) return;
    const target = targetOf({ kind: 'ssh' }, connection);
    const path = await pickFolder(target, `Open folder on ${connection.name}`);
    if (path) addProject('ssh', path, connection.id, `${baseName(path) || path} @ ${connection.name}`);
};

const clone = async () => {
    const url = await askText('Clone repository', { label: 'Repository URL', placeholder: 'https://github.com/user/repo.git or git@host:user/repo.git' });
    if (!url?.trim()) return;
    const where = await modal('Clone to', (close) => el('div.modal-body', {}, el('div.actions', {},
        el('button.btn', { type: 'button', onclick: () => close({ kind: 'local' }) }, 'This device'),
        ...connections.map((connection) => el('button.btn', { type: 'button', onclick: () => close({ kind: 'ssh', connection }) }, connection.name)))));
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

export const renderWelcome = () => {
    const list = projects();
    const card = (project) => el('li.project-card', {},
        el('button.project-open', { type: 'button', onclick: () => openProject(project) }, icon(project.kind === 'ssh' ? 'server' : 'folder'),
            el('span', {}, el('strong', {}, project.name), el('span.muted', {}, project.kind === 'ssh' ? `${connectionOf(project)?.name ?? 'missing connection'}: ${project.root}` : project.root))),
        iconButton('pencil', `Rename ${project.name}`, async () => {
            const name = await askText('Rename project', { value: project.name });
            if (name) { saveProjects(projects().map((item) => (item.id === project.id ? { ...item, name } : item))); renderWelcome(); }
        }),
        iconButton('x', `Remove ${project.name} from the list`, () => { saveProjects(projects().filter((item) => item.id !== project.id)); renderWelcome(); }));
    welcome.replaceChildren(el('div.welcome-inner', {},
        el('header.welcome-head', {}, el('h1', {}, 'CodeNow'), el('p.muted', {}, 'Local and SSH projects, JetBrains keys, built-in Git.'),
            app.project ? iconButton('x', 'Back to project', () => { welcome.hidden = true; }) : null),
        el('div.welcome-actions', {},
            el('button.btn.pri', { type: 'button', onclick: openLocal }, icon('folder-open'), ' Open folder'),
            el('button.btn', { type: 'button', onclick: openRemote }, icon('server'), ' Open on SSH host'),
            el('button.btn', { type: 'button', onclick: clone }, icon('git-branch'), ' Clone repository'),
            el('button.btn', { type: 'button', onclick: chooseConnection }, icon('key'), ' Connections')),
        native ? null : el('p.banner', {}, 'Browser preview: files live in memory; SSH, terminals and Git need the CodeNow app.'),
        el('h2', {}, 'Projects'),
        list.length ? el('ul.project-list', {}, list.map(card)) : el('p.muted', {}, 'No projects yet. Open a folder on this device or on an SSH host.')));
};

export const showWelcome = () => { renderWelcome(); welcome.hidden = false; welcome.querySelector('button')?.focus(); };

export const mountProjects = async (container) => {
    welcome = container;
    await loadAll();
    renderWelcome();
    const last = projects().find((item) => item.id === localStorage.getItem('codenow-last-project'));
    if (last && !(await openProject(last))) showWelcome();
    if (!last) showWelcome();
};
