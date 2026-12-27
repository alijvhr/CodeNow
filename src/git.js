/* Contract: built-in Git as in JetBrains IDEs: commit view, rollback, diff, branches, update project, push, stash, auto fetch, log with graph, and conflict resolution with automatic merging of simple conflicts. */
import { fs, run, join, baseName } from './backend.js';
import { app, isMobile, relative } from './state.js';
import { el, emit, on, askText, askChoice, confirmAction, modal, showMenu, toast, iconButton, busy } from './ui.js';
import { icon } from './icons.js';
import { settings } from './settings.js';
import { openDiff, openFile, openDocs, reloadAll, saveAll, setGitStates } from './workbench.js';
import { graphLanes, parseLog, parseNameStatus, parseRecent, parseRefs, parseStatus } from './git-parse.js';
import { autoResolve, hasConflicts } from './merge-resolve.js';

const mergeConfig = ['-c', 'merge.conflictStyle=diff3', '-c', 'rerere.enabled=true', '-c', 'rerere.autoUpdate=true', '-c', 'core.editor=true'];
let repo = false;
let status = null;
let operation = null;
let view;
let logView;
let statusButton;
let branchWidget;
let fetchTimer;
const unchecked = new Set();

/** Runs git in the project; throws with git's message on failure unless `allowFail`. */
export const git = async (args, { allowFail = false, input, seconds = 300 } = {}) => {
    const output = await run(app.target, app.root, ['git', '-c', 'core.quotepath=off', '-c', 'color.ui=never', ...args], { input, seconds });
    if (output.code !== 0 && !allowFail) throw new Error((output.stderr || output.stdout).trim() || `git ${args[0]} failed`);
    return output;
};

const inProgress = async () => {
    for (const [ref, name] of [['MERGE_HEAD', 'merge'], ['REBASE_HEAD', 'rebase'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']]) {
        if ((await git(['rev-parse', '-q', '--verify', ref], { allowFail: true })).code === 0) return name;
    }
    const rebasing = await git(['rev-parse', '--git-path', 'rebase-merge'], { allowFail: true });
    if (rebasing.code === 0 && rebasing.stdout.trim()) {
        const path = rebasing.stdout.trim();
        const absolute = /^([\\/]|[A-Za-z]:)/.test(path) ? path : join(app.root, path);
        if (await fs.list(app.target, absolute).then(() => true, () => false)) return 'rebase';
    }
    return null;
};

let refreshing = null;
let again = false;
/** Re-reads git state; a call during a refresh runs one more refresh after it, so callers never see stale state. */
export const refreshStatus = () => {
    if (refreshing) { again = true; return refreshing; }
    refreshing = (async () => {
        do {
            again = false;
            await readStatus();
        } while (again);
        refreshing = null;
    })();
    return refreshing;
};

const readStatus = async () => {
    try {
        if (!app.root) return;
        const probe = await git(['rev-parse', '--show-toplevel'], { allowFail: true }).catch(() => ({ code: -1 }));
        repo = probe.code === 0;
        if (!repo) { status = null; operation = null; publish(); return; }
        status = parseStatus((await git(['status', '--porcelain=v1', '-z', '-b', '--untracked-files=all'])).stdout);
        operation = await inProgress();
        publish();
    } catch (error) {
        toast(`Git: ${error.message ?? error}`, 'error');
    }
};

const publish = () => {
    const states = new Map((status?.files ?? []).map((file) => [join(app.root, file.path), file.state]));
    setGitStates(states);
    emit('git-status', states);
    renderView();
    renderStatusButton();
};

const conflicts = () => (status?.files ?? []).filter((file) => file.state === 'conflict');

const renderStatusButton = () => {
    const name = status?.detached ? 'detached HEAD' : status?.branch || '…';
    for (const button of [statusButton, branchWidget]) {
        if (!button) continue;
        button.hidden = !repo;
        if (!repo) continue;
        button.replaceChildren(icon('git-branch'), el('span', {}, name),
            status?.behind ? el('span.behind', { title: `${status.behind} incoming commits` }, `↓${status.behind}`) : '',
            status?.ahead ? el('span.ahead', { title: `${status.ahead} outgoing commits` }, `↑${status.ahead}`) : '');
    }
};

// ---- Commit view -------------------------------------------------------------------------------

const letter = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: 'U', conflict: '!', ignored: 'I' };

const fileRow = (file) => {
    const full = join(app.root, file.path);
    const box = el('input', { type: 'checkbox', checked: !unchecked.has(file.path), 'aria-label': `Include ${file.path}`,
        onchange: (event) => { if (event.target.checked) unchecked.delete(file.path); else unchecked.add(file.path); } });
    return el('li.change', { dataset: { git: file.state } },
        file.state === 'conflict' ? null : box,
        el('button.change-name', { type: 'button', title: `${file.path}${file.from ? ` (from ${file.from})` : ''}`,
            onclick: () => (file.state === 'conflict' ? openFile(full) : showDiff(full)),
            ondblclick: () => openFile(full),
            oncontextmenu: (event) => showMenu(event, changeMenu(file)) },
        el('span.code', {}, letter[file.state]), el('span', {}, baseName(file.path)), el('span.muted', {}, ` ${file.path.includes('/') ? file.path.replace(/\/[^/]+$/, '') : ''}`)));
};

const changeMenu = (file) => {
    const full = join(app.root, file.path);
    return [
        { label: 'Show diff', shortcut: 'Ctrl+D', run: () => showDiff(full) },
        { label: 'Open', shortcut: 'F4', run: () => openFile(full) },
        file.state === 'conflict' ? { label: 'Resolve conflicts…', run: resolveDialog } : null,
        '-',
        { label: 'Rollback…', shortcut: 'Ctrl+Alt+Z', run: () => rollback([file]) },
        file.state === 'untracked' ? { label: 'Add to VCS', shortcut: 'Ctrl+Alt+A', run: () => busy('Add', async () => { await git(['add', '--', file.path]); refreshStatus(); }) } : null,
        file.state === 'untracked' ? { label: 'Add to .gitignore', run: () => ignore(file.path) } : null,
        { label: 'Show history', run: () => showLog({ path: file.path }) },
        { label: 'Copy path', run: () => navigator.clipboard?.writeText(full) },
    ];
};

const renderView = () => {
    if (!view) return;
    const body = view.querySelector('.view-body');
    if (!app.root) { body.replaceChildren(); return; }
    if (!repo) {
        body.replaceChildren(el('div.empty-state', {}, el('p', {}, 'This project is not a Git repository.'),
            el('button.btn.pri', { type: 'button', onclick: () => busy('Create repository', async () => { await git(['init']); refreshStatus(); }) }, 'Create Git repository')));
        return;
    }
    const files = status?.files.filter((file) => file.state !== 'ignored') ?? [];
    const groups = [
        ['Merge conflicts', files.filter((file) => file.state === 'conflict')],
        ['Changes', files.filter((file) => !['conflict', 'untracked'].includes(file.state))],
        ['Unversioned files', files.filter((file) => file.state === 'untracked')],
    ].filter(([, list]) => list.length);
    const message = body.querySelector('textarea')?.value ?? localStorage.getItem(`codenow-commit-${app.project.id}`) ?? '';
    const amend = body.querySelector('[name=amend]')?.checked ?? false;
    const banner = operation ? el('div.banner', {}, el('strong', {}, `${operation[0].toUpperCase()}${operation.slice(1)} in progress`),
        el('span', {}, conflicts().length ? ` · ${conflicts().length} conflicted files` : ' · conflicts resolved'),
        el('div.actions', {},
            conflicts().length ? el('button.btn.pri', { type: 'button', onclick: resolveDialog }, 'Resolve…') : el('button.btn.pri', { type: 'button', onclick: continueOperation }, 'Continue'),
            el('button.btn.danger', { type: 'button', onclick: abortOperation }, 'Abort'))) : null;
    const textarea = el('textarea.in.commit-message', { placeholder: 'Commit message', 'aria-label': 'Commit message', rows: 4, spellcheck: 'true',
        oninput: (event) => localStorage.setItem(`codenow-commit-${app.project.id}`, event.target.value),
        onkeydown: (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); commit(false); } } });
    textarea.value = message;
    body.replaceChildren(banner ?? '',
        el('div.changes', {}, groups.length ? groups.map(([title, list]) => el('details.change-group', { open: true },
            el('summary', {}, el('label', {}, title === 'Merge conflicts' ? null : el('input', { type: 'checkbox', checked: list.every((file) => !unchecked.has(file.path)), 'aria-label': `Include all ${title}`,
                onchange: (event) => { list.forEach((file) => (event.target.checked ? unchecked.delete(file.path) : unchecked.add(file.path))); renderView(); } }), ` ${title} `), el('span.muted', {}, String(list.length))),
            el('ul', {}, list.map(fileRow)))) : el('p.muted.empty-state', {}, 'No local changes')),
        el('div.commit-box', {}, textarea,
            el('label.check', {}, el('input', { type: 'checkbox', name: 'amend', checked: amend, onchange: async (event) => {
                if (event.target.checked && !textarea.value) textarea.value = (await git(['log', '-1', '--format=%B'], { allowFail: true })).stdout.trim();
            } }), ' Amend'),
            el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => commit(true) }, 'Commit and Push…'),
                el('button.btn.pri', { type: 'button', onclick: () => commit(false) }, 'Commit'))));
};

const commit = async (push) => {
    const body = view.querySelector('.view-body');
    const message = body.querySelector('textarea').value.trim();
    const amend = body.querySelector('[name=amend]').checked;
    if (conflicts().length) return toast('Resolve the merge conflicts first.', 'error');
    if (!message) return toast('Enter a commit message.', 'error');
    await saveAll();
    const files = (status?.files ?? []).filter((file) => file.state !== 'ignored' && !unchecked.has(file.path));
    if (!files.length && !amend && !operation) return toast('Select files to commit.', 'error');
    const paths = files.flatMap((file) => (file.from ? [file.from, file.path] : [file.path]));
    const done = await busy('Commit', async () => {
        if (paths.length) await git(['add', '-A', '--', ...paths]);
        const args = ['commit', '-F', '-', ...(amend ? ['--amend'] : [])];
        // A merge must be committed whole; otherwise commit only the selected files, as JetBrains does.
        if (!operation) args.push(...(paths.length ? ['--only', '--', ...paths] : ['--only']));
        await git(args, { input: `${message}\n` });
        return true;
    });
    if (!done) return;
    body.querySelector('textarea').value = '';
    body.querySelector('[name=amend]').checked = false;
    localStorage.removeItem(`codenow-commit-${app.project.id}`);
    unchecked.clear();
    toast(amend ? 'Commit amended.' : `Committed ${files.length} files.`);
    if (operation === 'merge') operation = null;
    await refreshStatus();
    emit('git-changed');
    if (push) pushDialog();
};

// ---- Diff -------------------------------------------------------------------------------

/** The text of a project file as the editor has it, else from disk; '' if it cannot be read. */
const workingText = async (path) => {
    const open = openDocs().find((doc) => doc.path === path);
    return open ? [...open.editors][0].view.state.doc.toString() : fs.read(app.target, path).then((file) => file.content, () => '');
};

const textAt = async (rev, path) => {
    const output = await git(['show', `${rev}:${path}`], { allowFail: true });
    return output.code === 0 ? output.stdout : '';
};

/** Diffs the repository file `path` between revision `from` and revision `to`, or the working tree without `to`. */
const diffRevision = async ({ from, to, path, oldPath = path, fromLabel = from }) => {
    const full = join(app.root, path);
    openDiff({ title: `${baseName(path)} (${to ? `${fromLabel} ↔ ${to}` : fromLabel})`, left: await textAt(from, oldPath), right: to ? await textAt(to, path) : await workingText(full),
        path: full, leftLabel: fromLabel, rightLabel: to ?? 'Your version', editable: !to });
};

export const showDiff = async (path) => {
    const rel = relative(path);
    await diffRevision({ from: 'HEAD', path: rel, oldPath: status?.files.find((file) => file.path === rel)?.from ?? rel });
};

/** Asks for a branch, tag or commit; branches and tags are offered as suggestions. */
const pickRef = async (title, label = 'Branch, tag or commit') => {
    const names = (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes', 'refs/tags'], { allowFail: true })).stdout.split('\n').filter(Boolean);
    return modal(title, (close) => {
        const input = el('input.in', { list: 'git-refs', 'aria-label': label, autofocus: true, spellcheck: 'false' });
        return el('form.modal-body', { onsubmit: (event) => { event.preventDefault(); close(input.value.trim()); } },
            el('label.field', {}, el('span', {}, label), input), el('datalist', { id: 'git-refs' }, names.map((name) => el('option', { value: name }))),
            el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => close(undefined) }, 'Cancel'), el('button.btn.pri', { type: 'submit' }, 'OK')));
    });
};

const compareWithRevision = async (path) => {
    if (!repo) return toast('This project is not a Git repository.', 'error');
    const ref = await pickRef('Compare with branch or revision');
    if (!ref) return;
    if (ref.startsWith('-') || (await git(['rev-parse', '-q', '--verify', `${ref}^{commit}`], { allowFail: true })).code !== 0) return toast(`Unknown revision: ${ref}`, 'error');
    await diffRevision({ from: ref, path: relative(path) });
};

const compareWithClipboard = async (path) => {
    let text = await Promise.resolve(navigator.clipboard?.readText()).catch(() => undefined);
    // Webviews may refuse clipboard reads; pasting by hand always works.
    if (typeof text !== 'string') text = await askText('Compare with clipboard', { label: 'Paste the text to compare', multiline: true });
    if (text === undefined) return;
    openDiff({ title: `${baseName(path)} ↔ clipboard`, left: text, right: await workingText(path), path, leftLabel: 'Clipboard', rightLabel: 'Your version', editable: true });
};

const compareFiles = async ([first, second]) => openDiff({ title: `${baseName(first)} ↔ ${baseName(second)}`, left: await workingText(first), right: await workingText(second),
    path: second, leftLabel: relative(first), rightLabel: relative(second), editable: true });

/** Lists the files that differ between `from` and `to` (the working tree without `to`) next to the commits; each opens its diff. */
const compareRefs = async (from, to) => {
    const output = await git(['diff', '--name-status', '-z', '-M', from, ...(to ? [to] : []), '--'], { allowFail: true });
    if (output.code !== 0) return toast(output.stderr.trim(), 'error');
    const files = parseNameStatus(output.stdout);
    if (!to) {
        await refreshStatus();
        for (const { path } of status.files.filter((file) => file.state === 'untracked')) {
            const known = files.find((file) => file.path === path);
            if (known) known.code = 'M'; else files.push({ code: 'A', path });
        }
    }
    await showLog({ range: `${from}...${to ?? 'HEAD'}` });
    logView.querySelector('.log-title').textContent = `Compare ${from} with ${to ?? 'working tree'}`;
    logView.querySelector('.log-details').replaceChildren(
        el('div.commit-meta', {}, files.length ? `Changed files: ${files.length}, ${from} → ${to ?? 'working tree'}` : 'No differences.'),
        fileList(files, (file) => {
            // On a phone the bottom panel would cover the diff.
            if (isMobile()) document.querySelector('[data-panel-close]')?.click();
            diffRevision({ from, to, path: file.path, oldPath: file.from });
        }));
};

const fileList = (files, open) => el('ul.commit-files', {}, files.map((file) => el('li', {}, el('button.change-name', { type: 'button',
    dataset: { git: file.code === 'A' ? 'added' : file.code === 'D' ? 'deleted' : 'modified' }, onclick: () => open(file) },
el('span.code', {}, file.code), ` ${file.path}`))));

export const rollback = async (files) => {
    const names = files.map((file) => file.path);
    if (!(await confirmAction('Rollback changes', `Discard local changes in ${names.length === 1 ? names[0] : `${names.length} files`}? Unversioned files are deleted.`, 'Rollback', true))) return;
    await busy('Rollback', async () => {
        const tracked = files.filter((file) => file.state !== 'untracked' && file.state !== 'added');
        const added = files.filter((file) => file.state === 'added');
        if (tracked.length) await git(['checkout', 'HEAD', '--', ...tracked.flatMap((file) => (file.from ? [file.from] : [file.path]))]);
        for (const file of [...added, ...files.filter((item) => item.from)]) await git(['rm', '-q', '--cached', '-f', '--', file.path], { allowFail: true });
        for (const file of [...files.filter((item) => item.state === 'untracked'), ...added]) await fs.remove(app.target, join(app.root, file.path)).catch(() => {});
    });
    await reloadAll(true);
    emit('files-changed-external');
    refreshStatus();
};

const ignore = async (path) => {
    const file = join(app.root, '.gitignore');
    const current = await fs.read(app.target, file).catch(() => null);
    const text = `${current?.content ?? ''}${current?.content && !current.content.endsWith('\n') ? '\n' : ''}/${path}\n`;
    if (!current) await fs.create(app.target, file).catch(() => {});
    await fs.write(app.target, file, text, current?.hash ?? null);
    refreshStatus();
};

// ---- Update, fetch, push, stash -------------------------------------------------------------------------------

/** After a merge-like command: auto-resolve simple conflicts, then show what is left. */
const afterMerge = async (label) => {
    await refreshStatus();
    if (!conflicts().length) {
        await reloadAll(true);
        emit('files-changed-external');
        return;
    }
    if (settings().autoResolve) await resolveSimple(true);
    await reloadAll(true);
    emit('files-changed-external');
    if (conflicts().length) {
        toast(`${label}: ${conflicts().length} files have conflicts.`, 'error');
        resolveDialog();
    } else if (operation) {
        if (await confirmAction('Conflicts resolved', `All conflicts were resolved automatically. Continue the ${operation}?`, 'Continue')) continueOperation();
    }
};

export const updateProject = async () => {
    if (!repo) return;
    await saveAll();
    if (!status?.upstream) return toast('The current branch has no upstream branch. Push it first, or set one.', 'error');
    const method = await askChoice('Update project', `Update ${status.branch} from ${status.upstream}. Local changes are stashed and restored.`, [
        { label: 'Cancel', value: null },
        { label: 'Merge', value: 'merge', primary: settings().updateMethod === 'merge' },
        { label: 'Rebase', value: 'rebase', primary: settings().updateMethod === 'rebase' }]);
    if (!method) return;
    const result = await busy('Update project', () => git([...mergeConfig, 'pull', '--autostash', '--no-edit', method === 'rebase' ? '--rebase' : '--no-rebase'], { allowFail: true }));
    if (!result) return;
    if (result.code !== 0 && !/CONFLICT|conflict/.test(result.stdout + result.stderr)) toast(`Update failed: ${(result.stderr || result.stdout).trim()}`, 'error');
    else if (result.code === 0) toast((result.stdout.trim().split('\n').pop()) || 'Project updated.');
    await afterMerge('Update');
};

export const fetchAll = async (quiet = false) => {
    if (!repo) return;
    const result = quiet ? await git(['fetch', '--all', '--prune', '--quiet'], { allowFail: true }).catch(() => null) : await busy('Fetch', () => git(['fetch', '--all', '--prune']));
    if (!quiet && result) toast('Fetched all remotes.');
    refreshStatus();
};

export const pushDialog = async () => {
    if (!repo) return;
    await refreshStatus();
    const upstream = status?.upstream;
    const range = upstream ? `${upstream}..HEAD` : 'HEAD';
    const outgoing = parseLog((await git(['log', range, '-n', '200', '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e'], { allowFail: true })).stdout);
    const remotes = (await git(['remote'], { allowFail: true })).stdout.split('\n').filter(Boolean);
    if (!remotes.length) return toast('Add a remote first (git remote add origin <url>).', 'error');
    const choice = await modal(`Push ${status.branch}`, (close) => {
        const force = el('input', { type: 'checkbox', name: 'force' });
        const tags = el('input', { type: 'checkbox', name: 'tags' });
        const remote = el('select.in', { 'aria-label': 'Remote' }, remotes.map((name) => el('option', { value: name }, name)));
        return el('div.modal-body', {},
            el('p', {}, upstream ? `${outgoing.length} commits to ${upstream}` : `New branch: ${status.branch} → `, upstream ? null : remote),
            el('ul.commit-list', {}, outgoing.slice(0, 50).map((commit) => el('li', {}, el('code', {}, commit.hash.slice(0, 8)), ` ${commit.subject}`))),
            el('label.check', {}, force, ' Force push (with lease)'), el('label.check', {}, tags, ' Push tags'),
            el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => close(null) }, 'Cancel'),
                el('button.btn.pri', { type: 'button', onclick: () => close({ force: force.checked, tags: tags.checked, remote: remote.value }) }, 'Push')));
    });
    if (!choice) return;
    const args = ['push', ...(choice.force ? ['--force-with-lease'] : []), ...(choice.tags ? ['--follow-tags'] : [])];
    if (!upstream) args.push('-u', choice.remote, 'HEAD');
    const result = await busy('Push', () => git(args, { allowFail: true }));
    if (!result) return;
    if (result.code === 0) toast(`Pushed ${status.branch}.`);
    else if (/rejected|fetch first|non-fast-forward/.test(result.stderr)) {
        if (await confirmAction('Push rejected', 'The remote has commits you do not have. Update the project first, then push again?', 'Update project')) updateProject();
    } else toast(`Push failed: ${result.stderr.trim()}`, 'error');
    refreshStatus();
};

const stash = async () => {
    const message = await askText('Stash changes', { label: 'Message (optional)' });
    if (message === undefined) return;
    await saveAll();
    await busy('Stash', () => git(['stash', 'push', '-u', ...(message ? ['-m', message] : [])]));
    await reloadAll(true);
    emit('files-changed-external');
    refreshStatus();
};

const unstash = async () => {
    const list = (await git(['stash', 'list', '--format=%gd%x1f%s%x1f%cr'])).stdout.split('\n').filter(Boolean).map((line) => line.split('\x1f'));
    if (!list.length) return toast('No stashes.');
    const picked = await modal('Unstash changes', (close) => el('div.modal-body', {}, el('ul.pick-list', {}, list.map(([ref, subject, when]) => el('li', {},
        el('span', {}, el('code', {}, ref), ` ${subject} `, el('span.muted', {}, when)),
        el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => close({ ref, action: 'drop' }) }, 'Drop'),
            el('button.btn', { type: 'button', onclick: () => close({ ref, action: 'apply' }) }, 'Apply'),
            el('button.btn.pri', { type: 'button', onclick: () => close({ ref, action: 'pop' }) }, 'Pop')))))));
    if (!picked) return;
    if (picked.action === 'drop' && !(await confirmAction('Drop stash', `Drop ${picked.ref}?`, 'Drop', true))) return;
    const result = await busy('Unstash', () => git([...mergeConfig, 'stash', picked.action, picked.ref], { allowFail: true }));
    if (result?.code && !/CONFLICT/.test(result.stdout + result.stderr)) toast(result.stderr.trim(), 'error');
    await afterMerge('Unstash');
};

// ---- Branches -------------------------------------------------------------------------------

/** Checkout; if local changes block it, offer JetBrains' smart checkout (stash, checkout, unstash). True when the checkout happened. */
const checkout = async (args) => {
    await saveAll();
    const result = await busy('Checkout', () => git(['checkout', ...args], { allowFail: true }));
    if (!result) return false;
    if (result.code !== 0) {
        if (/would be overwritten|commit your changes or stash/.test(result.stderr) &&
            await confirmAction('Smart checkout', 'Local changes would be overwritten. Stash them, check out, and restore them?', 'Smart checkout')) {
            const done = await busy('Smart checkout', async () => {
                await git(['stash', 'push', '-u', '-m', 'CodeNow smart checkout']);
                const switched = await git(['checkout', ...args], { allowFail: true });
                // Restored also when the checkout still fails, so the changes never stay hidden in the stash.
                const popped = await git([...mergeConfig, 'stash', 'pop'], { allowFail: true });
                if (switched.code !== 0) toast(switched.stderr.trim(), 'error');
                if (popped.code !== 0 && !/CONFLICT/.test(popped.stdout + popped.stderr)) toast(`Local changes are kept in the stash: ${popped.stderr.trim()}`, 'error');
                return switched.code === 0;
            });
            await afterMerge('Smart checkout');
            return Boolean(done);
        }
        toast(result.stderr.trim(), 'error');
    }
    await reloadAll(true);
    emit('files-changed-external');
    refreshStatus();
    return result.code === 0;
};

const mergeLike = async (label, args) => {
    await saveAll();
    const result = await busy(label, () => git([...mergeConfig, ...args], { allowFail: true }));
    if (!result) return;
    if (result.code !== 0 && !/CONFLICT|conflict/.test(result.stdout + result.stderr)) toast(`${label} failed: ${(result.stderr || result.stdout).trim()}`, 'error');
    else if (result.code === 0) toast(`${label}: done.`);
    await afterMerge(label);
};

const pull = (method, remote, branch) => mergeLike('Pull', ['pull', '--autostash', '--no-edit', method === 'rebase' ? '--rebase' : '--no-rebase', remote, branch]);
const splitRemote = (name) => [name.slice(0, name.indexOf('/')), name.slice(name.indexOf('/') + 1)];

const newTag = async (at) => {
    const name = (await askText('New tag', { label: at ? `Tag name (at ${at.slice(0, 8)})` : 'Tag name (at HEAD)' }))?.trim();
    if (!name) return;
    if (await busy('Tag', () => git(['tag', '--', name, ...(at ? [at] : [])]))) toast(`Tag ${name} created.`);
    showLog();
};

const setUpstream = async (branch) => {
    const upstream = await pickRef(`Tracked branch of ${branch}`, 'Remote branch (empty to stop tracking)');
    if (upstream === undefined) return;
    await busy('Tracked branch', () => git(['branch', upstream ? `--set-upstream-to=${upstream}` : '--unset-upstream', branch]));
    refreshStatus();
};

/** The JetBrains branch menu of one ref. */
const branchActions = (ref, refs) => {
    const current = status?.detached ? 'HEAD' : status?.branch;
    const isCurrent = !ref.remote && ref.name === current;
    const other = !isCurrent;
    const [remote, remoteBranch] = ref.remote ? splitRemote(ref.name) : ref.upstream ? splitRemote(ref.upstream) : [];
    // A remote branch checks out as its local branch, created when there is none.
    const switchTo = () => (!ref.remote ? checkout([ref.name]) : refs.some((item) => !item.remote && item.name === remoteBranch) ? checkout([remoteBranch]) : checkout(['--track', ref.name]));
    return [
        other && { label: 'Checkout', run: switchTo },
        { label: `New branch from ${ref.name}…`, run: () => newBranch(ref.name) },
        other && { label: `Checkout and rebase onto ${current}`, run: async () => { if (await switchTo()) await mergeLike('Rebase', ['rebase', '--autostash', current]); } },
        '-',
        other && { label: 'Compare with current', run: () => compareRefs(current, ref.name) },
        { label: 'Show diff with working tree', run: () => compareRefs(ref.name) },
        '-',
        other && { label: `Merge into ${current}`, run: () => mergeLike('Merge', ['merge', '--no-edit', '--autostash', ref.name]) },
        other && { label: `Rebase ${current} onto ${ref.name}`, run: () => mergeLike('Rebase', ['rebase', '--autostash', ref.name]) },
        ref.remote && { label: `Pull into ${current} using merge`, run: () => pull('merge', remote, remoteBranch) },
        ref.remote && { label: `Pull into ${current} using rebase`, run: () => pull('rebase', remote, remoteBranch) },
        isCurrent && ref.upstream && { label: 'Update…', run: updateProject },
        isCurrent && ref.upstream && { label: `Pull ${ref.upstream} using merge`, run: () => pull('merge', remote, remoteBranch) },
        isCurrent && ref.upstream && { label: `Pull ${ref.upstream} using rebase`, run: () => pull('rebase', remote, remoteBranch) },
        // Without a checkout only a fast-forward is possible; git refuses anything else.
        !ref.remote && other && ref.upstream && { label: 'Update', run: () => busy('Update', () => git(['fetch', remote, `${remoteBranch}:${ref.name}`])).then(refreshStatus) },
        !ref.remote && { label: 'Push…', run: () => (isCurrent ? pushDialog() : busy('Push', async () => {
            const [first] = (await git(['remote'])).stdout.split('\n');
            await git(ref.upstream ? ['push', remote, `${ref.name}:${remoteBranch}`] : ['push', '-u', first || 'origin', ref.name]);
            toast(`Pushed ${ref.name}.`);
        }).then(refreshStatus)) },
        !ref.remote && { label: `Tracked branch: ${ref.upstream || 'none'}…`, run: () => setUpstream(ref.name) },
        '-',
        !ref.remote && { label: 'Rename…', run: async () => {
            const name = await askText('Rename branch', { value: ref.name });
            if (name && name !== ref.name) { await busy('Rename', () => git(['branch', '-m', ref.name, name])); refreshStatus(); }
        } },
        !ref.remote && other && { label: 'Delete', run: async () => {
            if (!(await confirmAction('Delete branch', `Delete ${ref.name}?`, 'Delete', true))) return;
            const result = await git(['branch', '-d', ref.name], { allowFail: true });
            if (result.code !== 0 && await confirmAction('Branch not merged', `${ref.name} is not fully merged. Delete anyway?`, 'Force delete', true)) await busy('Delete', () => git(['branch', '-D', ref.name]));
            refreshStatus();
        } },
        ref.remote && { label: 'Delete remote branch', run: async () => {
            if (await confirmAction('Delete remote branch', `Delete ${remoteBranch} on ${remote}?`, 'Delete', true)) { await busy('Delete', () => git(['push', remote, '--delete', remoteBranch])); refreshStatus(); }
        } },
    ].filter(Boolean);
};

export const branchesPopup = async () => {
    if (!repo) return;
    await refreshStatus();
    const refs = parseRefs((await git(['for-each-ref', '--sort=-committerdate', '--format=%(refname)%1f%(refname:short)%1f%(upstream:short)%1f%(upstream:track)', 'refs/heads', 'refs/remotes'])).stdout);
    const reflog = parseRecent((await git(['reflog', '-n', '300', '--format=%gs'], { allowFail: true })).stdout);
    const current = status?.branch;
    const recent = [current, ...reflog.filter((name) => name !== current)].map((name) => refs.find((ref) => !ref.remote && ref.name === name)).filter(Boolean).slice(0, 5);
    await modal('Git branches', (close) => {
        const filter = el('input.in', { type: 'search', placeholder: 'Filter branches', 'aria-label': 'Filter branches', autofocus: true });
        const list = el('div.branch-list');
        const open = (event, ref) => {
            const button = event.currentTarget;
            showMenu(event, branchActions(ref, refs).map((action) => (action === '-' ? action : { ...action, run: () => { close(); action.run(); } })), button);
            // A modal dialog makes the rest of the page inert, so the menu has to live inside it.
            const menu = button.ownerDocument.querySelector('body > .menu');
            if (menu) { button.closest('dialog').append(menu); menu.querySelector('button')?.focus(); }
        };
        const draw = () => {
            const query = filter.value.toLowerCase();
            const match = (ref) => ref.name.toLowerCase().includes(query);
            const section = (title, items) => items.length ? [el('h3', {}, title), ...items.map((ref) => el('button.branch', { type: 'button', 'aria-current': !ref.remote && ref.name === current ? 'true' : null,
                onclick: (event) => open(event, ref) },
            icon(ref.remote ? 'globe' : 'git-branch'), el('span', {}, ref.name), el('span.muted', {}, [ref.upstream && `→ ${ref.upstream}`, ref.track].filter(Boolean).join(' '))))] : [];
            list.replaceChildren(...section('Recent', recent.filter(match)), ...section('Local', refs.filter((ref) => !ref.remote && !recent.includes(ref) && match(ref))),
                ...section('Remote', refs.filter((ref) => ref.remote && match(ref))));
        };
        filter.addEventListener('input', draw);
        draw();
        const top = (label, run) => el('button.btn', { type: 'button', onclick: () => { close(); run(); } }, label);
        return el('div.modal-body', {}, el('div.actions.start', {},
            top('+ New branch…', () => newBranch()),
            top('Checkout tag or revision…', async () => { const rev = await pickRef('Checkout tag or revision'); if (rev) checkout([rev]); }),
            top('New tag…', () => newTag()),
            top('Update project', updateProject),
            top('Push…', pushDialog),
            top('Fetch', () => fetchAll())), filter, list);
    });
};

const newBranch = async (from) => {
    const name = await askText('New branch', { label: from ? `Branch name (from ${from})` : 'Branch name' });
    if (!name?.trim()) return;
    await checkout(['-b', name.trim(), ...(from ? [from] : [])]);
};

// ---- Conflicts -------------------------------------------------------------------------------

/** Resolves the conflicts a three-way merge can settle; fully resolved files are marked resolved. */
export const resolveSimple = async (quiet = false) => {
    let fixed = 0;
    let files = 0;
    for (const file of conflicts()) {
        const path = join(app.root, file.path);
        const current = await fs.read(app.target, path).catch(() => null);
        if (!current || !hasConflicts(current.content)) continue;
        const result = autoResolve(current.content);
        if (!result.resolved) continue;
        fixed += result.resolved;
        await fs.write(app.target, path, result.text, current.hash);
        if (!result.remaining) { await git(['add', '--', file.path]); files++; }
    }
    await refreshStatus();
    if (!quiet || fixed) toast(fixed ? `Resolved ${fixed} simple conflicts${files ? `; ${files} files fully merged` : ''}.` : 'No simple conflicts to resolve.');
    return fixed;
};

export const resolveDialog = async () => {
    await refreshStatus();
    const rebase = operation === 'rebase';
    // During a rebase git's "ours" is the branch being rebased onto.
    const [yours, theirs] = rebase ? ['--theirs', '--ours'] : ['--ours', '--theirs'];
    await modal('Conflicts', (close) => {
        const list = el('ul.pick-list');
        const draw = () => list.replaceChildren(...conflicts().map((file) => el('li', {}, el('span', {}, el('span.code.conflict', {}, '!'), ` ${file.path}`),
            el('div.actions', {},
                el('button.btn', { type: 'button', onclick: () => take(file, yours) }, 'Accept Yours'),
                el('button.btn', { type: 'button', onclick: () => take(file, theirs) }, 'Accept Theirs'),
                el('button.btn.pri', { type: 'button', onclick: () => { close(); openFile(join(app.root, file.path)); toast('Use the Accept buttons above each conflict, then save: the file is marked resolved.'); } }, 'Merge…')))));
        const take = async (file, side) => {
            await busy('Resolve', async () => {
                if (file.code === 'DU' || file.code === 'UD' || file.code === 'DD') await git(['rm', '-q', '--', file.path], { allowFail: true });
                else { await git(['checkout', side, '--', file.path]); await git(['add', '--', file.path]); }
            });
            await reloadAll(true);
            await refreshStatus();
            if (!conflicts().length) { close(); if (operation && await confirmAction('All conflicts resolved', `Continue the ${operation}?`, 'Continue')) continueOperation(); return; }
            draw();
        };
        draw();
        return el('div.modal-body', {}, el('p.muted', {}, `${operation ?? 'Merge'}: “Yours” is your local branch, “Theirs” is the incoming one.`), list,
            el('div.actions', {}, el('button.btn', { type: 'button', icon: 'wand-sparkles', onclick: async () => { await resolveSimple(); await reloadAll(true); draw(); if (!conflicts().length) close(); } }, ' Resolve simple conflicts'),
                el('button.btn.danger', { type: 'button', onclick: () => { close(); abortOperation(); } }, 'Abort'),
                el('button.btn', { type: 'button', onclick: () => close() }, 'Close')));
    }, { wide: true });
};

/** A saved conflicted file without markers is marked resolved. */
on('saved', async (path) => {
    if (!path || !repo) return;
    const rel = relative(path);
    const file = conflicts().find((item) => item.path === rel);
    if (!file) return scheduleRefresh();
    const current = await fs.read(app.target, path).catch(() => null);
    if (current && !hasConflicts(current.content)) {
        await git(['add', '--', rel]);
        await refreshStatus();
        toast(`${rel} marked as resolved.`);
        if (!conflicts().length && operation && await confirmAction('All conflicts resolved', `Continue the ${operation}?`, 'Continue')) continueOperation();
    }
});

const continueOperation = async () => {
    const args = operation === 'merge' ? ['commit', '--no-edit'] : [operation, '--continue'];
    const result = await busy(`Continue ${operation}`, () => git([...mergeConfig, ...args], { allowFail: true }));
    if (result?.code && !/CONFLICT/.test(result.stdout + result.stderr)) toast(result.stderr.trim() || result.stdout.trim(), 'error');
    await afterMerge(`Continue ${operation}`);
};

const abortOperation = async () => {
    if (!operation || !(await confirmAction(`Abort ${operation}`, 'Discard the merge state and the conflict resolutions?', 'Abort', true))) return;
    await busy('Abort', () => git([operation, '--abort']));
    await reloadAll(true);
    emit('files-changed-external');
    refreshStatus();
};

// ---- Log -------------------------------------------------------------------------------

const laneColors = ['#4c9be8', '#e8774c', '#5fb760', '#c25fd4', '#d4b44c', '#4cc7c0', '#e84c7d', '#8a8ae8'];
let logFilter = {};

const graphCell = (row) => {
    const width = 14;
    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('width', String(row.width * width + 4));
    svg.setAttribute('height', '24');
    svg.setAttribute('aria-hidden', 'true');
    const x = (lane) => lane * width + width / 2 + 2;
    for (const [x1, y1, x2, y2] of row.segments) {
        const line = document.createElementNS(svgNs, 'line');
        Object.entries({ x1: x(x1), y1: y1 * 24, x2: x(x2), y2: y2 * 24, stroke: laneColors[Math.max(x1, x2) % laneColors.length], 'stroke-width': '2' }).forEach(([k, v]) => line.setAttribute(k, String(v)));
        svg.append(line);
    }
    const dot = document.createElementNS(svgNs, 'circle');
    Object.entries({ cx: x(row.col), cy: 12, r: 4, fill: laneColors[row.col % laneColors.length] }).forEach(([k, v]) => dot.setAttribute(k, String(v)));
    svg.append(dot);
    return svg;
};

export const showLog = async (filter = logFilter) => {
    logFilter = filter;
    emit('show-panel', 'git');
    if (!logView || !repo) return;
    const search = logView.querySelector('[name=log-search]');
    const args = ['log', '--date-order', '-n', '500', '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e'];
    if (filter.range) args.push(filter.range); else args.push(filter.branch ?? '--all');
    if (search.value.trim()) args.push(`--grep=${search.value.trim()}`, '-i');
    if (filter.path) args.push('--follow', '--', filter.path);
    const commits = parseLog((await git(args, { allowFail: true })).stdout);
    const rows = filter.path || search.value.trim() ? commits.map(() => ({ col: 0, segments: [[0, 0, 0, 1]], width: 1 })) : graphLanes(commits);
    logView.querySelector('.log-title').textContent = filter.path ? `History of ${filter.path}` : filter.range ? `Compare ${filter.range}` : 'Log';
    logView.querySelector('[name=log-reset]').hidden = !filter.path && !filter.range;
    const table = logView.querySelector('.log-rows');
    table.replaceChildren(...commits.map((commit, index) => el('button.log-row', { type: 'button',
        onclick: (event) => { table.querySelectorAll('[aria-selected]').forEach((node) => node.removeAttribute('aria-selected')); event.currentTarget.setAttribute('aria-selected', 'true'); showCommit(commit); },
        oncontextmenu: (event) => showMenu(event, commitMenu(commit)) },
    el('span.graph', {}, graphCell(rows[index])),
    el('span.subject', {}, commit.refs.map((ref) => el(`span.ref${ref.startsWith('tag:') ? '.tag' : ref.includes('/') ? '.remote' : ''}`, {}, ref.replace('HEAD -> ', '➜ '))), commit.subject),
    el('span.author', {}, commit.author), el('span.date', {}, new Date(commit.time).toLocaleString()))));
};

const showCommit = async (commit) => {
    const details = logView.querySelector('.log-details');
    const parent = commit.parents[0];
    const changed = parseNameStatus((await git(['show', '--format=', '--name-status', '-z', '-M', commit.hash], { allowFail: true })).stdout.replace(/^\n+/, ''));
    const body = (await git(['show', '-s', '--format=%B', commit.hash], { allowFail: true })).stdout.trim();
    details.replaceChildren(el('div.commit-meta', {}, el('code', {}, commit.hash.slice(0, 10)), ` ${commit.author} <${commit.email}> · ${new Date(commit.time).toLocaleString()}`),
        el('pre.commit-body', {}, body),
        fileList(changed, async (file) => {
            openDiff({ title: `${baseName(file.path)} @ ${commit.hash.slice(0, 7)}`, left: parent ? await textAt(parent, file.from ?? file.path) : '', right: await textAt(commit.hash, file.path),
                path: join(app.root, file.path), leftLabel: parent ? parent.slice(0, 8) : 'empty', rightLabel: commit.hash.slice(0, 8) });
        }));
};

const commitMenu = (commit) => [
    { label: 'Copy revision number', run: () => navigator.clipboard?.writeText(commit.hash) },
    { label: 'Checkout revision', run: () => checkout([commit.hash]) },
    { label: 'New branch…', run: () => newBranch(commit.hash) },
    { label: 'New tag…', run: () => newTag(commit.hash) },
    '-',
    { label: 'Cherry-pick', run: () => mergeLike('Cherry-pick', ['cherry-pick', commit.hash]) },
    { label: 'Revert commit', run: () => mergeLike('Revert', ['revert', '--no-edit', commit.hash]) },
    { label: 'Reset current branch to here…', run: async () => {
        const mode = await askChoice('Git reset', `Reset ${status?.branch} to ${commit.hash.slice(0, 8)}?`, [
            { label: 'Cancel', value: null }, { label: 'Soft', value: '--soft' }, { label: 'Mixed', value: '--mixed', primary: true }, { label: 'Hard', value: '--hard', danger: true }]);
        if (!mode || (mode === '--hard' && !(await confirmAction('Hard reset', 'Discard all local changes?', 'Reset', true)))) return;
        await busy('Reset', () => git(['reset', mode, commit.hash]));
        await reloadAll(true);
        emit('files-changed-external');
        refreshStatus();
        showLog();
    } },
];

export const mountGit = (container, logContainer, branchButton) => {
    view = container;
    statusButton = branchButton;
    branchButton.addEventListener('click', branchesPopup);
    branchWidget = document.querySelector('[data-branch-widget]');
    branchWidget?.addEventListener('click', branchesPopup);
    on('compare-files', compareFiles);
    on('file-compare', compareWithRevision);
    on('file-clipboard', compareWithClipboard);
    container.append(el('div.view-head', {}, el('h2', {}, 'Commit'),
        iconButton('refresh-cw', 'Refresh', refreshStatus),
        iconButton('arrow-down', 'Update project (Ctrl+T)', updateProject),
        iconButton('download', 'Fetch', () => fetchAll()),
        iconButton('arrow-up', 'Push (Ctrl+Shift+K)', pushDialog),
        iconButton('ellipsis-vertical', 'More Git actions', (event) => showMenu(event, [
            { label: 'Branches…', shortcut: 'Ctrl+Shift+`', run: branchesPopup },
            { label: 'Stash changes…', run: stash },
            { label: 'Unstash changes…', run: unstash },
            { label: 'Resolve conflicts…', run: resolveDialog, disabled: !conflicts().length },
            { label: 'Resolve simple conflicts', run: () => resolveSimple(), disabled: !conflicts().length },
            { label: 'Rollback all…', run: () => rollback(status?.files.filter((file) => file.state !== 'ignored' && file.state !== 'conflict') ?? []) },
            { label: 'Show log', shortcut: 'Alt+9', run: () => showLog({}) },
        ], event.currentTarget))), el('div.view-body.commit-view'));
    logView = logContainer;
    logContainer.append(el('div.log-head', {}, el('strong.log-title', {}, 'Log'),
        el('input.in', { name: 'log-search', type: 'search', placeholder: 'Filter by message', 'aria-label': 'Filter commits', onchange: () => showLog() }),
        el('button.btn', { type: 'button', name: 'log-reset', hidden: true, onclick: () => showLog({}) }, 'All branches'),
        iconButton('refresh-cw', 'Refresh log', () => showLog())),
    el('div.log-split', {}, el('div.log-rows', { role: 'list' }), el('div.log-details')));
    on('project', () => { unchecked.clear(); logFilter = {}; refreshStatus().then(() => { if (repo) showLog(); }); scheduleFetch(); });
    on('files-changed', scheduleRefresh);
    on('git-changed', () => showLog());
    on('file-history', (path) => showLog({ path: relative(path) }));
    on('file-diff', showDiff);
    on('file-rollback', (path) => {
        const file = status?.files.find((item) => item.path === relative(path));
        if (file) rollback([file]); else toast('No local changes in this file.');
    });
    addEventListener('focus', scheduleRefresh);
    document.addEventListener('settingschange', (event) => { if ('autoFetch' in (event.detail ?? {})) scheduleFetch(); });
};

let refreshTimer;
const scheduleRefresh = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refreshStatus, 600); };

const scheduleFetch = () => {
    clearInterval(fetchTimer);
    const minutes = settings().autoFetch;
    if (minutes > 0) fetchTimer = setInterval(() => { if (repo && !document.hidden) fetchAll(true); }, minutes * 60_000);
};

export const isRepo = () => repo;
