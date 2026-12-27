/* Contract: the editor area: documents, tabs and split panes (layout tree), saving with on-disk change checks, previews, diff tabs, untitled files, detached code windows, recent files and navigation history. */
import { Annotation } from '@codemirror/state';
import { createDiff } from './diff-view.js';
import { EditorView } from '@codemirror/view';
import { fs, baseName, join, openExternal } from './backend.js';
import { createEditor } from './editor.js';
import { el, emit, iconButton, askChoice, askText, showMenu, toast } from './ui.js';
import { activeDocument, app, canDetach, isMobile, relative, setActiveDocument } from './state.js';
import { adopt, openWindow } from './windows.js';
import { settings, updateSettings } from './settings.js';
import { languageFor, loadLanguage } from './languages.js';

const sync = Annotation.define();
const media = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon',
    bmp: 'image/bmp', avif: 'image/avif', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', pdf: 'application/pdf' };
const binary = /\.(zip|gz|tgz|xz|7z|rar|jar|war|class|exe|dll|so|dylib|o|a|bin|woff2?|ttf|otf|eot|psd|sqlite|db)$/i;

const docs = new Map();
let panes = [];
// Each window has its own split tree: a root is { host, layout, last (focused pane), window? }.
let main = null;
const popups = new Set();
let focused = null;
let counter = 0;
let untitled = 0;
let recent = [];
const nav = { back: [], forward: [] };

const sessionKey = () => `codenow-session-${app.project?.id}`;
const recentKey = () => `codenow-recent-${app.project?.id}`;

export const activePane = () => focused;
export const activeTab = () => focused?.tabs.find((tab) => tab.id === focused.active);
export const activeEditor = () => activeTab()?.editor;
export const openDocs = () => [...docs.values()];
export const recentFiles = () => recent.filter((path) => path.startsWith(app.root));
export const dirtyDocs = () => [...docs.values()].filter((doc) => doc.dirty);

const mainPane = () => panes.includes(main.last) ? main.last : panes.find((pane) => pane.root === main);
const removable = (pane) => pane.root !== main || main.layout.type === 'split';

const newPane = (root = main) => {
    const pane = { id: `pane-${++counter}`, tabs: [], active: null, root };
    pane.tabbar = el('div.tabbar', { role: 'tablist', 'aria-label': 'Open files', onwheel: (event) => { pane.tabbar.scrollLeft += event.deltaY; } });
    pane.tools = el('div.pane-tools', {},
        iconButton('columns-2', 'Split right (Ctrl+\\)', () => split(pane, 'row')),
        iconButton('rows-3', 'Split down', () => split(pane, 'column')),
        iconButton('ellipsis-vertical', 'Pane actions', (event) => showMenu(event, paneMenu(pane), event.currentTarget)));
    pane.body = el('div.pane-body');
    pane.el = el('section.pane', { dataset: { pane: pane.id }, onpointerdown: () => focusPane(pane) },
        el('div.pane-head', {}, pane.tabbar, iconButton('plus', 'New untitled file', () => newFile(pane), { dataset: { newTab: '' } }), el('span.spacer'), pane.tools), pane.body,
        el('div.pane-empty', {}, el('p', {}, 'No open files'), el('p.hint', {}, 'Shift Shift: search everywhere · Ctrl+Shift+N: go to file · Ctrl+E: recent files')));
    panes.push(pane);
    return pane;
};

const focusPane = (pane) => {
    if (!pane) return;
    pane.root.last = pane;
    if (focused === pane) return;
    focused?.el.classList.remove('focused');
    focused = pane;
    pane.el.classList.add('focused');
    const tab = activeTab();
    emit('active', { tab, path: tab?.path, editor: tab?.editor });
};

const render = () => {
    const build = (node) => {
        if (node.type === 'pane') return node.pane.el;
        const container = el(`div.split.${node.dir}`);
        node.children.forEach((child, index) => {
            const part = build(child);
            part.style.flex = `${child.size ?? 1} 1 0`;
            if (index) container.append(gutter(node, index, container));
            container.append(part);
        });
        return container;
    };
    for (const root of [main, ...popups]) {
        root.host.replaceChildren(build(root.layout));
        root.host.classList.toggle('multi', panes.length > 1);
    }
    for (const pane of panes) { pane.el.classList.toggle('empty', !pane.tabs.length); adopt(pane.el); }
    requestAnimationFrame(() => panes.forEach((pane) => activeTabOf(pane)?.editor?.view.requestMeasure()));
    saveSession();
};

const gutter = (node, index, container) => el('div.gutter', {
    role: 'separator', 'aria-orientation': node.dir === 'row' ? 'vertical' : 'horizontal',
    onpointerdown: (event) => {
        event.preventDefault();
        const win = event.target.ownerDocument.defaultView;
        const before = node.children[index - 1];
        const after = node.children[index];
        const parts = [...container.children].filter((child) => !child.classList.contains('gutter'));
        const total = (before.size ?? 1) + (after.size ?? 1);
        const a = parts[index - 1].getBoundingClientRect();
        const b = parts[index].getBoundingClientRect();
        const horizontal = node.dir === 'row';
        const start = horizontal ? a.left : a.top;
        const span = horizontal ? b.right - a.left : b.bottom - a.top;
        const move = (pointer) => {
            const ratio = Math.min(0.9, Math.max(0.1, ((horizontal ? pointer.clientX : pointer.clientY) - start) / span));
            before.size = total * ratio;
            after.size = total * (1 - ratio);
            parts[index - 1].style.flex = `${before.size} 1 0`;
            parts[index].style.flex = `${after.size} 1 0`;
        };
        const up = () => { win.removeEventListener('pointermove', move); win.removeEventListener('pointerup', up); saveSession(); };
        win.addEventListener('pointermove', move);
        win.addEventListener('pointerup', up);
    },
});

const findNode = (node, pane, parent = null) => {
    if (node.type === 'pane') return node.pane === pane ? { node, parent } : null;
    for (const child of node.children) {
        const found = findNode(child, pane, node);
        if (found) return found;
    }
    return null;
};

/** Splits `pane` and moves (a copy of) its active file into the new pane. */
export const split = (pane = focused, dir = 'row') => {
    const { root } = pane;
    if (root === main && settings().viewMode !== 'panes') updateSettings({ viewMode: 'panes' });
    const created = newPane(root);
    const { node, parent } = findNode(root.layout, pane);
    const leaf = { type: 'pane', pane: created };
    if (parent && parent.dir === dir) parent.children.splice(parent.children.indexOf(node) + 1, 0, leaf);
    else {
        const replacement = { type: 'split', dir, children: [{ type: 'pane', pane }, leaf], size: node.size };
        if (parent) parent.children[parent.children.indexOf(node)] = replacement;
        else root.layout = replacement;
    }
    const tab = activeTabOf(pane);
    render();
    focusPane(created);
    if (tab?.path && tab.kind === 'file') openFile(tab.path, { pane: created });
    return created;
};

const removePane = (pane) => {
    if (!panes.includes(pane)) return;
    const { root } = pane;
    const { node, parent } = findNode(root.layout, pane);
    if (!parent) {
        // The last pane of a detached window closes the window; the main window keeps one.
        if (root === main) return;
        popups.delete(root);
        panes = panes.filter((other) => other !== pane);
        if (focused === pane) { focused = null; focusPane(mainPane()); }
        root.window.close();
        render();
        return;
    }
    parent.children.splice(parent.children.indexOf(node), 1);
    if (parent.children.length === 1) {
        const [only] = parent.children;
        const grand = root.layout === parent ? null : findParent(root.layout, parent);
        only.size = parent.size;
        if (grand) grand.children[grand.children.indexOf(parent)] = only;
        else root.layout = only;
    }
    panes = panes.filter((other) => other !== pane);
    if (focused === pane) { focused = null; focusPane(panes.find((other) => other.root === root)); }
    render();
};

const findParent = (node, target) => {
    if (node.type === 'pane') return null;
    if (node.children.includes(target)) return node;
    for (const child of node.children) {
        const found = findParent(child, target);
        if (found) return found;
    }
    return null;
};

/** Tabs mode keeps one pane: every other pane's tabs move into it. */
const applyViewMode = () => {
    const [first, ...others] = panes.filter((pane) => pane.root === main);
    if (settings().viewMode === 'panes' || !others.length) return;
    for (const pane of others) {
        for (const tab of [...pane.tabs]) {
            if (tab.path && first.tabs.some((other) => other.path === tab.path && other.kind === tab.kind)) closeTab(tab, true);
            else moveTab(tab, first);
        }
    }
    panes = panes.filter((pane) => !others.includes(pane));
    main.layout = { type: 'pane', pane: first };
    focused = null;
    focusPane(first);
    render();
};

const activeTabOf = (pane) => pane.tabs.find((tab) => tab.id === pane.active);

const renderTabs = (pane) => {
    pane.tabbar.replaceChildren(...pane.tabs.map((tab) => {
        const dirty = tab.doc?.dirty;
        const button = el('div.tab', {
            role: 'tab', tabindex: '0', 'data-kind': tab.kind, title: tab.path ? relative(tab.path) : tab.title, 'aria-selected': String(tab.id === pane.active),
            dataset: { git: tab.path ? gitState(tab.path) : '' },
            onclick: () => activate(tab), onauxclick: (event) => { if (event.button === 1) closeTab(tab); },
            oncontextmenu: (event) => showMenu(event, tabMenu(tab)),
            onkeydown: (event) => { if (event.key === 'Enter') activate(tab); },
        }, el('span.tab-name', {}, tab.title), dirty ? el('span.dirty', { title: 'Unsaved changes', 'aria-label': 'Unsaved changes' }, '●') : null,
        iconButton('x', `Close ${tab.title}`, (event) => { event.stopPropagation(); closeTab(tab); }, { tabindex: '-1' }));
        return button;
    }));
    pane.el.classList.toggle('empty', !pane.tabs.length);
    pane.tabbar.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
};

let gitStates = new Map();
const gitState = (path) => gitStates.get(path) ?? '';
export const setGitStates = (states) => { gitStates = states; panes.forEach(renderTabs); };

const activate = (tab, focus = true) => {
    const pane = tab.pane;
    pane.active = tab.id;
    for (const other of pane.tabs) other.el.hidden = other !== tab;
    renderTabs(pane);
    focusPane(pane);
    if (tab.path) {
        recent = [tab.path, ...recent.filter((path) => path !== tab.path)].slice(0, 50);
        localStorage.setItem(recentKey(), JSON.stringify(recent));
    }
    emit('active', { tab, path: tab.path, editor: tab.editor });
    const doc = pane.el.ownerDocument;
    if (focus && doc !== activeDocument()) { doc.defaultView?.focus(); setActiveDocument(doc); }
    if (tab.editor) {
        tab.editor.view.requestMeasure();
        if (focus && !isMobile()) tab.editor.view.focus();
    }
    saveSession();
};

const moveTab = (tab, target) => {
    const source = tab.pane;
    source.tabs = source.tabs.filter((other) => other !== tab);
    tab.pane = target;
    target.tabs.push(tab);
    target.body.append(tab.el);
    adopt(tab.el);
    if (source.active === tab.id) source.active = source.tabs.at(-1)?.id ?? null;
    const next = activeTabOf(source);
    if (next) activate(next, false);
    renderTabs(source);
    activate(tab);
};

const tabMenu = (tab) => [
    { label: 'Close', shortcut: 'Ctrl+F4', run: () => closeTab(tab) },
    { label: 'Close other tabs', run: () => tab.pane.tabs.filter((other) => other !== tab).forEach((other) => closeTab(other)) },
    { label: 'Close all tabs', run: () => [...tab.pane.tabs].forEach((other) => closeTab(other)) },
    { label: 'Close unmodified tabs', run: () => tab.pane.tabs.filter((other) => !other.doc?.dirty).forEach((other) => closeTab(other)) },
    '-',
    { label: 'Split right', run: () => { activate(tab); split(tab.pane, 'row'); } },
    { label: 'Split down', run: () => { activate(tab); split(tab.pane, 'column'); } },
    panes.length > 1 ? { label: 'Move to next pane', run: () => {
        const source = tab.pane;
        moveTab(tab, panes[(panes.indexOf(source) + 1) % panes.length]);
        if (source.root !== main && !source.tabs.length) removePane(source);
    } } : null,
    canDetach() ? { label: 'Open in new window', run: () => detach([tab], tab.pane) } : null,
    '-',
    tab.path ? { label: 'Copy path', run: () => tab.el.ownerDocument.defaultView.navigator.clipboard?.writeText(tab.path) } : null,
    tab.path ? { label: 'Copy relative path', run: () => tab.el.ownerDocument.defaultView.navigator.clipboard?.writeText(relative(tab.path)) } : null,
    tab.path ? { label: 'Select in project view', shortcut: 'Alt+F1', run: () => emit('reveal', tab.path) } : null,
    tab.path ? { label: 'Show history', run: () => emit('file-history', tab.path) } : null,
    tab.path ? { label: 'Show diff with HEAD', run: () => emit('file-diff', tab.path) } : null,
];

const paneMenu = (pane) => [
    { label: 'Close all tabs in pane', run: () => [...pane.tabs].forEach((tab) => closeTab(tab)) },
    removable(pane) ? { label: 'Close pane', run: () => { [...pane.tabs].forEach((tab) => closeTab(tab, true)); removePane(pane); } } : null,
    canDetach() ? { label: 'Open in new window', run: () => detach([...pane.tabs], pane) } : null,
    { label: settings().viewMode === 'panes' ? 'View mode: single window (tabs)' : 'View mode: panes', run: () => updateSettings({ viewMode: settings().viewMode === 'panes' ? 'tabs' : 'panes' }) },
];

export const closeTab = async (tab, force = false) => {
    const pane = tab.pane;
    const doc = tab.doc;
    const last = doc && [...doc.editors].length === 1;
    if (!force && last && doc.dirty) {
        const choice = await askChoice('Unsaved changes', `${doc.title ?? baseName(doc.path)} has unsaved changes.`, [
            { label: 'Cancel', value: 'cancel' }, { label: "Don't save", value: 'discard', danger: true }, { label: 'Save', value: 'save', primary: true }]);
        if (!choice || choice === 'cancel') return false;
        if (choice === 'save' && !(await saveDoc(doc))) return false;
    }
    tab.dispose?.();
    if (doc) {
        doc.editors.delete(tab.editor);
        if (!doc.editors.size) docs.delete(doc.path ?? doc.title);
    }
    tab.editor?.destroy();
    tab.el.remove();
    const index = pane.tabs.indexOf(tab);
    pane.tabs.splice(index, 1);
    if (pane.active === tab.id) {
        const next = pane.tabs[Math.min(index, pane.tabs.length - 1)];
        pane.active = next?.id ?? null;
        if (next) activate(next, false);
    }
    renderTabs(pane);
    if (!pane.tabs.length && removable(pane)) removePane(pane);
    else render();
    if (!activeTab()) emit('active', {});
    return true;
};

const addTab = (pane, tab) => {
    tab.id = `tab-${++counter}`;
    tab.pane = pane;
    tab.el = el('div.tab-body', { hidden: true });
    pane.tabs.push(tab);
    pane.body.append(tab.el);
    return tab;
};

const markDirty = (doc, dirty) => {
    if (doc.dirty === dirty) return;
    doc.dirty = dirty;
    panes.forEach(renderTabs);
    emit('dirty', doc);
};

const textEditor = (tab, doc, content) => {
    const editor = createEditor({
        parent: tab.el, doc: content, path: doc.path ?? doc.title,
        onChange: (update) => {
            if (update.docChanged) {
                if (!update.transactions.some((tr) => tr.annotation(sync))) {
                    for (const other of doc.editors) if (other !== editor) other.view.dispatch({ changes: update.changes, annotations: sync.of(true) });
                }
                const text = update.state.doc;
                markDirty(doc, text.length !== doc.saved.length || text.toString() !== doc.saved);
                if (settings().autosave === 'delay') { clearTimeout(doc.timer); doc.timer = setTimeout(() => saveDoc(doc, true), 1500); }
                if (doc.preview) schedulePreview(tab);
            }
            if (tab === activeTab()) emit('cursor', editor);
        },
    });
    editor.view.dom.addEventListener('focusin', () => { if (tab.pane !== focused) focusPane(tab.pane); });
    return editor;
};

/** Opens (or focuses) `path`; `line` and `col` are 1-based. */
export const openFile = async (path, { line, col = 1, pane = focused, focus = true, pushNav = true } = {}) => {
    if (!app.target) return null;
    if (pushNav) recordNav();
    let tab = pane.tabs.find((other) => other.path === path && other.kind === 'file');
    if (!tab) {
        tab = addTab(pane, { kind: 'file', path, title: baseName(path) });
        const ext = path.split('.').pop().toLowerCase();
        if (media[ext]) {
            await mountMedia(tab, path, media[ext]);
        } else if (binary.test(path)) {
            tab.el.append(el('div.tab-message', {}, 'Binary file: not shown in the editor.'));
        } else {
            let doc = docs.get(path);
            if (!doc) {
                try {
                    const file = await fs.read(app.target, path);
                    doc = { path, hash: file.hash, saved: file.content, dirty: false, editors: new Set() };
                    docs.set(path, doc);
                } catch (error) {
                    tab.el.append(el('div.tab-message', {}, `Cannot open ${baseName(path)}: ${error?.message ?? error}`));
                }
            }
            if (doc) {
                const source = [...doc.editors][0];
                tab.doc = doc;
                tab.editor = textEditor(tab, doc, source ? source.view.state.doc.toString() : doc.saved);
                doc.editors.add(tab.editor);
                const id = languageFor(path).id;
                if (id === 'markdown' || id === 'html') addPreviewToggle(tab, id);
            }
        }
    }
    activate(tab, focus);
    if (line && tab.editor) {
        const { view } = tab.editor;
        const target = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines));
        const pos = Math.min(target.from + Math.max(0, col - 1), target.to);
        view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
        if (focus) view.focus();
    }
    return tab;
};

const mountMedia = async (tab, path, type) => {
    try {
        const url = URL.createObjectURL(new Blob([await fs.bytes(app.target, path)], { type }));
        tab.dispose = () => URL.revokeObjectURL(url);
        const node = type.startsWith('image/') ? el('img', { src: url, alt: baseName(path) }) :
            type.startsWith('audio/') ? el('audio', { src: url, controls: true }) :
            type.startsWith('video/') ? el('video', { src: url, controls: true }) : el('iframe', { src: url, title: baseName(path) });
        tab.el.append(el('div.media-preview', {}, node));
    } catch (error) {
        tab.el.append(el('div.tab-message', {}, `Cannot preview: ${error?.message ?? error}`));
    }
};

const addPreviewToggle = (tab, kind) => {
    tab.previewKind = kind;
    const toggle = el('button.btn.preview-toggle', { type: 'button', 'aria-pressed': 'false', onclick: () => togglePreview(tab) }, 'Preview');
    tab.el.prepend(el('div.tab-toolbar', {}, toggle));
    tab.previewButton = toggle;
};

const togglePreview = async (tab) => {
    const on = tab.previewButton.getAttribute('aria-pressed') !== 'true';
    tab.previewButton.setAttribute('aria-pressed', String(on));
    tab.el.classList.toggle('with-preview', on);
    tab.doc.preview = on;
    if (on) {
        tab.previewEl ??= tab.el.appendChild(el('div.rendered-preview', { onclick: previewLink, onauxclick: previewLink }));
        tab.previewEl.hidden = false;
        await renderPreview(tab);
    } else if (tab.previewEl) tab.previewEl.hidden = true;
};

// Links in a preview never navigate the app or open an app window: web links go to the system browser.
const previewLink = (event) => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    if (/^https?:/i.test(link.getAttribute('href'))) openExternal(link.href);
};

let previewTimer;
const schedulePreview = (tab) => { clearTimeout(previewTimer); previewTimer = setTimeout(() => renderPreview(tab), 300); };
const renderPreview = async (tab) => {
    if (!tab.previewEl || tab.previewEl.hidden) return;
    const source = tab.editor.view.state.doc.toString();
    const [{ marked }, { default: DOMPurify }] = await Promise.all([import('marked'), import('dompurify')]);
    if (tab.previewKind === 'markdown') {
        tab.previewEl.innerHTML = DOMPurify.sanitize(marked.parse(source, { gfm: true }));
    } else {
        // Inert HTML: sanitized, no scripts, in a sandboxed frame.
        const frame = tab.previewEl.querySelector('iframe') ?? tab.previewEl.appendChild(el('iframe', { sandbox: '', title: 'HTML preview' }));
        frame.srcdoc = DOMPurify.sanitize(source, { WHOLE_DOCUMENT: true });
    }
};

/** A diff tab. With `editable`, the right side is the working file at `path`: one more editor of its document. */
export const openDiff = async ({ title, left, right, path, leftLabel = 'Before', rightLabel = 'After', editable = false }) => {
    const pane = focused;
    const support = await loadLanguage(languageFor(path ?? title)).catch(() => []);
    let doc = null;
    if (editable && path && !binary.test(path) && !media[path.split('.').pop().toLowerCase()]) {
        const file = docs.has(path) ? null : await fs.read(app.target, path).catch(() => null);
        doc = docs.get(path) ?? (file && !file.content.includes('\0') ? { path, hash: file.hash, saved: file.content, dirty: false, editors: new Set() } : null);
        if (doc) docs.set(path, doc);
    }
    const tab = addTab(pane, { kind: 'diff', path: null, title });
    const handle = doc && { get view() { return tab.diff.view; }, language: languageFor(path), destroy: () => {} };
    const onUpdate = (update) => {
        if (update.docChanged) {
            if (!update.transactions.some((tr) => tr.annotation(sync))) {
                for (const other of doc.editors) if (other !== handle) other.view.dispatch({ changes: update.changes, annotations: sync.of(true) });
            }
            const text = update.state.doc;
            markDirty(doc, text.length !== doc.saved.length || text.toString() !== doc.saved);
            if (settings().autosave === 'delay') { clearTimeout(doc.timer); doc.timer = setTimeout(() => saveDoc(doc, true), 1500); }
        }
        if (tab === activeTab() && tab.editor) emit('cursor', handle);
    };
    const source = doc && [...doc.editors][0];
    tab.diff = createDiff({ parent: tab.el, left, right: doc ? source?.view.state.doc.toString() ?? doc.saved : right, leftLabel, rightLabel, support,
        onUpdate: doc ? onUpdate : null, onOpen: path ? () => openFile(path) : null });
    tab.dispose = () => tab.diff.destroy();
    if (doc) {
        tab.doc = doc;
        tab.editor = handle;
        doc.editors.add(handle);
        tab.el.addEventListener('focusin', () => { if (tab.pane !== focused) focusPane(tab.pane); });
    }
    activate(tab);
    return tab;
};

/** Opens an empty unsaved "Untitled-N" tab; saving it asks for a path. */
export const newFile = (pane = focused) => {
    if (!app.target) return;
    const title = `Untitled-${++untitled}`;
    const doc = { path: null, title, untitled: true, saved: '', dirty: false, editors: new Set() };
    docs.set(title, doc);
    const tab = addTab(pane, { kind: 'untitled', path: null, title });
    tab.doc = doc;
    tab.editor = textEditor(tab, doc, '');
    doc.editors.add(tab.editor);
    activate(tab);
};

const saveUntitled = async (doc) => {
    if (doc.saving) return false;
    doc.saving = true;
    try {
        const name = (await askText(`Save ${doc.title}`, { label: 'Path inside the project', placeholder: 'dir/name.ext' }))?.trim().replace(/^[\\/]+/, '');
        if (!name) return false;
        if (/(^|[\\/])\.\.?([\\/]|$)|[\\/]$/.test(name)) { toast('Use a file name without . or .. segments.', 'error'); return false; }
        const path = join(app.root, name);
        const parts = name.split('/');
        for (let index = 1; index < parts.length; index++) await fs.create(app.target, join(app.root, parts.slice(0, index).join('/')), true).catch(() => {});
        // create() fails on an existing name, so nothing is overwritten.
        await fs.create(app.target, path, false);
        const [first] = doc.editors;
        const content = first.view.state.doc.toString();
        doc.hash = await fs.write(app.target, path, content, null);
        docs.delete(doc.title);
        Object.assign(doc, { path, untitled: false, title: undefined, saved: content });
        docs.set(path, doc);
        for (const pane of panes) for (const tab of pane.tabs.filter((other) => other.doc === doc)) fileTab(tab, path);
        markDirty(doc, false);
        panes.forEach(renderTabs);
        if (activeTab()?.doc === doc) activate(activeTab());
        emit('saved', path);
        emit('files-changed');
        emit('files-changed-external');
        return true;
    } catch (error) {
        toast(`Save failed: ${error?.message ?? error}`, 'error');
        return false;
    } finally {
        doc.saving = false;
    }
};

// An untitled tab becomes a normal file tab. The editor is recreated so that its language, label and go to definition use the new path.
const fileTab = (tab, path) => {
    Object.assign(tab, { kind: 'file', path, title: baseName(path) });
    const old = tab.editor;
    const { doc: text, selection } = old.view.state;
    tab.doc.editors.delete(old);
    old.destroy();
    tab.editor = textEditor(tab, tab.doc, text.toString());
    tab.doc.editors.add(tab.editor);
    tab.editor.view.dispatch({ selection });
    const id = languageFor(path).id;
    if (id === 'markdown' || id === 'html') addPreviewToggle(tab, id);
};

/** Saves one document; with `silent`, a conflict (or an untitled file) is left for an explicit save. */
export const saveDoc = async (doc, silent = false) => {
    if (!doc.dirty) return true;
    if (doc.untitled) return silent ? false : saveUntitled(doc);
    const editor = [...doc.editors][0];
    const content = editor.view.state.doc.toString();
    try {
        doc.hash = await fs.write(app.target, doc.path, content, doc.hash);
    } catch (error) {
        const message = String(error?.message ?? error);
        if (silent) return false;
        if (!/changed on disk/.test(message)) { toast(`Save failed: ${message}`, 'error'); return false; }
        const choice = await askChoice('File changed on disk', `${relative(doc.path)} changed on disk since it was opened.`, [
            { label: 'Cancel', value: 'cancel' }, { label: 'Load disk version', value: 'reload', danger: true }, { label: 'Overwrite', value: 'overwrite', primary: true }]);
        if (choice === 'reload') { await reloadDoc(doc, true); return false; }
        if (choice !== 'overwrite') return false;
        doc.hash = await fs.write(app.target, doc.path, content, null);
    }
    doc.saved = content;
    markDirty(doc, false);
    emit('saved', doc.path);
    return true;
};

/** `untitled`: also ask a name for unsaved new files (an explicit save by the user, not git or autosave). */
export const saveAll = async (silent = false, untitled = false) => {
    for (const doc of dirtyDocs()) if (untitled || !doc.untitled) await saveDoc(doc, silent);
};

const reloadDoc = async (doc, force = false) => {
    if (doc.untitled || (doc.dirty && !force)) return;
    const file = await fs.read(app.target, doc.path);
    if (file.hash === doc.hash && !force) return;
    doc.hash = file.hash;
    doc.saved = file.content;
    for (const editor of doc.editors) {
        const { view } = editor;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: file.content }, annotations: sync.of(true) });
    }
    markDirty(doc, false);
};

/** Ctrl+Alt+Y: reload unmodified documents whose files changed on disk. */
export const reloadAll = async (force = false) => {
    for (const doc of docs.values()) await reloadDoc(doc, force && !doc.dirty).catch(() => {});
};

/** Re-points open documents after a rename or move in the project view. */
export const renamed = (from, to) => {
    for (const pane of panes) {
        for (const tab of pane.tabs) {
            if (tab.path && (tab.path === from || tab.path.startsWith(`${from}/`))) {
                const next = to + tab.path.slice(from.length);
                if (tab.doc && docs.get(tab.path) === tab.doc) { docs.delete(tab.path); docs.set(next, tab.doc); tab.doc.path = next; }
                tab.path = next;
                tab.title = baseName(next);
            }
        }
        renderTabs(pane);
    }
};

export const deleted = (path) => {
    for (const pane of panes) for (const tab of [...pane.tabs]) if (tab.path === path || tab.path?.startsWith(`${path}/`)) closeTab(tab, true);
};

const recordNav = () => {
    const tab = activeTab();
    if (!tab?.path) return;
    nav.back.push({ path: tab.path, pos: tab.editor?.view.state.selection.main.head ?? 0 });
    if (nav.back.length > 100) nav.back.shift();
    nav.forward = [];
};

export const navigate = async (direction) => {
    const [from, to] = direction < 0 ? [nav.back, nav.forward] : [nav.forward, nav.back];
    const entry = from.pop();
    if (!entry) return;
    const tab = activeTab();
    if (tab?.path) to.push({ path: tab.path, pos: tab.editor?.view.state.selection.main.head ?? 0 });
    const opened = await openFile(entry.path, { pushNav: false });
    opened?.editor?.view.dispatch({ selection: { anchor: Math.min(entry.pos, opened.editor.view.state.doc.length) }, scrollIntoView: true });
};

export const cycleTab = (step) => {
    const pane = focused;
    if (!pane?.tabs.length) return;
    const index = pane.tabs.findIndex((tab) => tab.id === pane.active);
    activate(pane.tabs[(index + step + pane.tabs.length) % pane.tabs.length]);
};

const saveSession = () => {
    if (!app.project) return;
    const save = (node) => node.type === 'pane' ?
        { type: 'pane', size: node.size, files: node.pane.tabs.filter((tab) => tab.kind === 'file').map((tab) => tab.path), active: activeTabOf(node.pane)?.path } :
        { type: 'split', dir: node.dir, size: node.size, children: node.children.map(save) };
    // Detached windows come back as panes of the main window.
    const trees = [main, ...popups].map((root) => save(root.layout));
    localStorage.setItem(sessionKey(), JSON.stringify(trees.length > 1 ? { type: 'split', dir: 'row', children: trees } : trees[0]));
};

/** Moves `tabs` of `source` into a new window with its own pane. */
export const detach = (tabs, source) => {
    const root = {};
    root.window = openWindow(tabs[0]?.title ?? 'Editor', () => reattach(root));
    if (!root.window) return;
    const { win, doc } = root.window;
    root.host = el('main.workbench', { 'aria-label': 'Editors' });
    doc.body.append(root.host);
    const pane = newPane(root);
    root.layout = { type: 'pane', pane };
    popups.add(root);
    render();
    for (const tab of tabs) moveTab(tab, pane);
    if (!source.tabs.length && removable(source)) removePane(source);
    else render();
    focused?.el.classList.remove('focused');
    focused = null;
    focusPane(pane);
    win.addEventListener('focus', () => focusPane(root.last));
    win.addEventListener('blur', autosave);
};

// The window of `root` is closing: its tabs return to the main window.
const reattach = (root) => {
    if (!popups.delete(root)) return;
    const target = mainPane();
    const gone = panes.filter((pane) => pane.root === root);
    for (const pane of gone) {
        for (const tab of [...pane.tabs]) {
            if (tab.path && target.tabs.some((other) => other.path === tab.path && other.kind === tab.kind)) closeTab(tab, true);
            else moveTab(tab, target);
        }
    }
    panes = panes.filter((pane) => !gone.includes(pane));
    focused?.el.classList.remove('focused');
    focused = null;
    focusPane(target);
    render();
};

const autosave = () => { if (settings().autosave !== 'off' && app.target) saveAll(true); };

/** Closes everything (asking about unsaved files); false if the user cancelled. */
export const closeAll = async () => {
    if (dirtyDocs().length) {
        const choice = await askChoice('Unsaved changes', `${dirtyDocs().length} file(s) have unsaved changes.`, [
            { label: 'Cancel', value: 'cancel' }, { label: "Don't save", value: 'discard', danger: true }, { label: 'Save all', value: 'save', primary: true }]);
        if (!choice || choice === 'cancel') return false;
        if (choice === 'save') await saveAll(false, true);
        if (choice === 'save' && dirtyDocs().length) return false;
    }
    for (const pane of [...panes]) for (const tab of [...pane.tabs]) await closeTab(tab, true);
    for (const root of [...popups]) root.window.close();
    return true;
};

/** Mounts the workbench and restores the project's last layout and files. */
export const startWorkbench = async (container) => {
    for (const root of [...popups]) root.window.close();
    main = { host: container };
    panes = [];
    focused = null;
    recent = JSON.parse(localStorage.getItem(recentKey()) ?? '[]');
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(sessionKey()) ?? 'null'); } catch { saved = null; }
    if (settings().viewMode !== 'panes' && saved?.type === 'split') saved = { type: 'pane', files: collect(saved), active: null };
    const opens = [];
    const restore = (node) => {
        if (!node || node.type === 'pane') {
            const pane = newPane();
            opens.push([pane, node?.files ?? [], node?.active]);
            return { type: 'pane', pane, size: node?.size };
        }
        return { type: 'split', dir: node.dir, size: node.size, children: node.children.map(restore) };
    };
    main.layout = restore(saved);
    render();
    focusPane(panes[0]);
    for (const [pane, files, active] of opens) {
        for (const path of files) await openFile(path, { pane, focus: false, pushNav: false });
        const tab = pane.tabs.find((other) => other.path === active);
        if (tab) activate(tab, false);
    }
    for (const pane of [...panes]) if (!pane.tabs.length && removable(pane)) removePane(pane);
    focusPane(panes[0]);
};
const collect = (node) => node.type === 'pane' ? node.files : node.children.flatMap(collect);

document.addEventListener('settingschange', (event) => { if ('viewMode' in (event.detail ?? {}) && main) applyViewMode(); });
// Back in the main window, keys act on its own editor again.
addEventListener('focus', () => { setActiveDocument(document); if (main && focused?.root !== main) focusPane(mainPane()); });
addEventListener('blur', autosave);
document.addEventListener('visibilitychange', () => { if (document.hidden) autosave(); });
