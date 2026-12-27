/* Contract: the project tree: lazily listed folders, file actions (new, rename, delete, copy path) and git status colours. */
import { fs, join, parentOf, baseName } from './backend.js';
import { app, relative } from './state.js';
import { el, emit, on, askText, confirmAction, showMenu, toast, iconButton } from './ui.js';
import { icon } from './icons.js';
import { openFile, renamed, deleted } from './workbench.js';

const hidden = new Set(['.git']);
let tree;
let expanded = new Set();
let selected = null;
// A second file picked with Ctrl+click or "Select for compare".
let marked = null;
let statuses = new Map();
const key = () => `codenow-expanded-${app.project?.id}`;

const persist = () => localStorage.setItem(key(), JSON.stringify([...expanded]));

const row = (path, type, depth) => {
    const name = baseName(path) || path;
    const open = type === 'directory' && expanded.has(path);
    const item = el('li', { role: 'treeitem', 'aria-expanded': type === 'directory' ? String(open) : null, dataset: { path, type } });
    const button = el('button.tree-row', {
        type: 'button', style: `padding-inline-start: ${depth * 14 + 6}px`, dataset: { git: statusOf(path, type) },
        'aria-selected': String(selected === path || marked === path),
        onclick: (event) => {
            if ((event.ctrlKey || event.metaKey) && type === 'file' && selected && selected !== path) { marked = path; button.setAttribute('aria-selected', 'true'); return; }
            marked = null;
            select(path, type, item);
        },
        ondblclick: () => { if (type === 'file') openFile(path); },
        oncontextmenu: (event) => {
            // Right-clicking one of two picked files keeps both.
            if (!marked || (path !== selected && path !== marked)) { marked = null; select(path, type, item, false); }
            showMenu(event, menu(path, type));
        },
    }, icon(type === 'directory' ? (open ? 'chevron-down' : 'chevron-right') : 'file', 'twisty'),
    type === 'directory' ? icon(open ? 'folder-open' : 'folder') : null, el('span', {}, name));
    item.append(button);
    if (open) item.append(el('ul', { role: 'group' }));
    return item;
};

const statusOf = (path, type) => {
    if (type !== 'directory') return statuses.get(path) ?? '';
    for (const [file, status] of statuses) if (file.startsWith(`${path}/`) && status !== 'ignored') return 'modified-dir';
    return '';
};

const fill = async (item, path, depth) => {
    const group = item.querySelector(':scope > ul');
    try {
        const entries = await fs.list(app.target, path);
        group.replaceChildren(...entries.filter((entry) => !hidden.has(entry.name)).map((entry) => row(join(path, entry.name), entry.type, depth + 1)));
        await Promise.all([...group.children].filter((child) => child.getAttribute('aria-expanded') === 'true')
            .map((child) => fill(child, child.dataset.path, depth + 1)));
    } catch (error) {
        group.replaceChildren(el('li.tree-error', {}, String(error?.message ?? error)));
    }
};

const depthOf = (path) => path === app.root ? 0 : relative(path).split('/').length;

const select = async (path, type, item, activate = true) => {
    selected = path;
    tree.querySelectorAll('.tree-row[aria-selected="true"]').forEach((node) => node.setAttribute('aria-selected', 'false'));
    item.querySelector(':scope > .tree-row').setAttribute('aria-selected', 'true');
    if (!activate) return;
    if (type === 'file') { openFile(path); return; }
    if (expanded.has(path)) expanded.delete(path); else expanded.add(path);
    persist();
    const replacement = row(path, type, depthOf(path));
    item.replaceWith(replacement);
    replacement.querySelector('.tree-row').setAttribute('aria-selected', 'true');
    replacement.querySelector('.tree-row').focus();
    if (expanded.has(path)) await fill(replacement, path, depthOf(path));
};

export const refreshTree = async () => {
    if (!tree || !app.root) return;
    const rootItem = el('li', { role: 'treeitem', 'aria-expanded': 'true', dataset: { path: app.root, type: 'directory' } },
        el('div.tree-root', {}, icon('folder-open'), el('strong', {}, app.project.name), el('span.muted', {}, app.root)), el('ul', { role: 'group' }));
    tree.replaceChildren(rootItem);
    await fill(rootItem, app.root, 0);
};

const folderOf = (path, type) => type === 'directory' ? path : parentOf(path);

export const newEntry = async (directory = false, base = selected ?? app.root) => {
    const type = base === app.root ? 'directory' : tree.querySelector(`li[data-path="${CSS.escape(base)}"]`)?.dataset.type ?? 'directory';
    const folder = folderOf(base, type);
    const name = await askText(directory ? 'New folder' : 'New file', { label: `Name (inside ${relative(folder) || '/'})`, placeholder: directory ? 'folder' : 'name.ext or dir/name.ext' });
    if (!name?.trim()) return;
    if (/(^|[\\/])\.\.?([\\/]|$)/.test(name)) return toast('Use a name without . or .. segments.', 'error');
    const path = join(folder, name.trim().replace(/^[\\/]+/, ''));
    try {
        const parts = relative(path).split('/');
        for (let index = 1; index < parts.length; index++) {
            const dir = join(app.root, parts.slice(0, index).join('/'));
            await fs.create(app.target, dir, true).catch(() => {});
        }
        await fs.create(app.target, path, directory);
        expanded.add(folder);
        persist();
        await refreshTree();
        if (!directory) openFile(path);
        emit('files-changed');
    } catch (error) {
        toast(`Could not create ${name}: ${error?.message ?? error}`, 'error');
    }
};

export const renameEntry = async (path = selected) => {
    if (!path || path === app.root) return;
    const name = await askText('Rename', { value: baseName(path), label: 'New name' });
    if (!name?.trim() || name === baseName(path) || /[\\/]/.test(name)) return;
    const to = join(parentOf(path), name.trim());
    try {
        await fs.rename(app.target, path, to);
        renamed(path, to);
        await refreshTree();
        emit('files-changed');
    } catch (error) {
        toast(`Rename failed: ${error?.message ?? error}`, 'error');
    }
};

export const deleteEntry = async (path = selected) => {
    if (!path || path === app.root) return;
    if (!(await confirmAction('Delete', `Delete ${relative(path)}? This cannot be undone.`, 'Delete', true))) return;
    try {
        await fs.remove(app.target, path);
        deleted(path);
        await refreshTree();
        emit('files-changed');
    } catch (error) {
        toast(`Delete failed: ${error?.message ?? error}`, 'error');
    }
};

// Ctrl+click needs a keyboard, so the menu can also remember one file and compare it with the next.
let compareBase = null;
const compareItems = (path, type) => {
    if (type !== 'file') return [];
    if (marked) return [{ label: 'Compare files', run: () => emit('compare-files', [selected, marked]) }];
    return [{ label: 'Select for compare', run: () => { compareBase = path; } },
        compareBase && compareBase !== path ? { label: `Compare with ${baseName(compareBase)}`, run: () => emit('compare-files', [compareBase, path]) } : null];
};

const menu = (path, type) => [
    { label: 'New file', shortcut: 'Alt+Insert', run: () => newEntry(false, path) },
    { label: 'New folder', run: () => newEntry(true, path) },
    '-',
    type === 'file' ? { label: 'Open', run: () => openFile(path) } : null,
    type === 'file' ? { label: 'Open in right pane', run: () => emit('open-split', path) } : null,
    { label: 'Rename…', shortcut: 'Shift+F6', run: () => renameEntry(path) },
    { label: 'Delete…', shortcut: 'Delete', run: () => deleteEntry(path) },
    '-',
    { label: 'Copy path', run: () => navigator.clipboard?.writeText(path) },
    { label: 'Copy relative path', run: () => navigator.clipboard?.writeText(relative(path)) },
    { label: 'Open in terminal', run: () => emit('terminal', folderOf(path, type)) },
    { label: 'Find in folder…', run: () => emit('find-in', folderOf(path, type)) },
    type === 'file' ? { label: 'Git: show history', run: () => emit('file-history', path) } : null,
    type === 'file' ? { label: 'Git: show diff', run: () => emit('file-diff', path) } : null,
    type === 'file' ? { label: 'Git: rollback…', run: () => emit('file-rollback', path) } : null,
    type === 'file' ? { label: 'Git: compare with branch or revision…', run: () => emit('file-compare', path) } : null,
    type === 'file' ? { label: 'Compare with clipboard', run: () => emit('file-clipboard', path) } : null,
    ...compareItems(path, type),
    '-',
    { label: 'Refresh', run: refreshTree },
];

/** Expands the folders down to `path` and selects it. */
export const reveal = async (path) => {
    let dir = parentOf(path);
    while (dir.startsWith(app.root) && dir !== app.root) { expanded.add(dir); dir = parentOf(dir); }
    persist();
    emit('show-view', 'explorer');
    await refreshTree();
    selected = path;
    const node = tree.querySelector(`li[data-path="${CSS.escape(path)}"] > .tree-row`);
    node?.setAttribute('aria-selected', 'true');
    node?.scrollIntoView({ block: 'center' });
    node?.focus();
};

export const mountExplorer = (container) => {
    tree = el('ul.tree', { role: 'tree', 'aria-label': 'Project files', tabindex: '-1',
        onkeydown: (event) => {
            const rows = [...tree.querySelectorAll('.tree-row')];
            const { activeElement } = tree.ownerDocument;
            const index = rows.indexOf(activeElement);
            const item = activeElement?.closest('li');
            if (event.key === 'ArrowDown') { event.preventDefault(); rows[index + 1]?.focus(); }
            if (event.key === 'ArrowUp') { event.preventDefault(); rows[index - 1]?.focus(); }
            if (event.key === 'F2' || (event.key === 'F6' && event.shiftKey)) { event.preventDefault(); renameEntry(item?.dataset.path); }
            if (event.key === 'Delete') { event.preventDefault(); deleteEntry(item?.dataset.path); }
            if ((event.key === 'ArrowRight' && item?.getAttribute('aria-expanded') === 'false') || (event.key === 'ArrowLeft' && item?.getAttribute('aria-expanded') === 'true')) {
                event.preventDefault();
                select(item.dataset.path, item.dataset.type, item);
            }
        } });
    container.append(el('div.view-head', {}, el('h2', {}, 'Project'),
        iconButton('file-plus', 'New file (Alt+Insert)', () => newEntry(false)),
        iconButton('folder-plus', 'New folder', () => newEntry(true)),
        iconButton('refresh-cw', 'Refresh', refreshTree),
        iconButton('chevron-up', 'Collapse all', () => { expanded.clear(); persist(); refreshTree(); })), el('div.view-body', {}, tree));
    on('project', () => {
        try { expanded = new Set(JSON.parse(localStorage.getItem(key()) ?? '[]')); } catch { expanded = new Set(); }
        selected = null;
        marked = null;
        compareBase = null;
        refreshTree();
    });
    on('git-status', (map) => {
        statuses = map;
        tree.querySelectorAll('.tree-row').forEach((node) => {
            const item = node.closest('li');
            node.dataset.git = statusOf(item.dataset.path, item.dataset.type);
        });
    });
    on('reveal', reveal);
    on('files-changed-external', refreshTree);
};
