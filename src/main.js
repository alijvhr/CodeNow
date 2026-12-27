/* Contract: app shell: tool windows (project, find, commit, terminal, git log; each can move to its own window), the titlebar toolbar, phone gestures, JetBrains IDE shortcuts and actions, status bar, settings, phone layout with a key row and pinch zoom. */
import './style.css';
import { unfoldAll } from '@codemirror/language';
import { collapseAll, collapseDocs, toggleBookmark } from '@alijvhr/ide-editor';
import { undo, redo, undoDepth, redoDepth, toggleComment, selectLine, indentMore, cursorCharLeft, cursorCharRight, cursorLineUp, cursorLineDown } from '@codemirror/commands';
import { openSearchPanel, gotoLine } from '@codemirror/search';
import { startCompletion, closeCompletion } from '@codemirror/autocomplete';
import { $, $$, el, on, emit, modal, showMenu } from './ui.js';
import { hydrateIcons } from './icons.js';
import { activeDocument, app, canDetach, isMobile, setActiveDocument } from './state.js';
import { adopt, eachDocument, openWindow } from './windows.js';
import { settings, updateSettings, defaults, themes } from './settings.js';
import { chooseMnemonic, jumpToMnemonic, showBookmarks } from './bookmarks.js';
import { native } from './backend.js';
import { activeEditor, activeTab, closeTab, cycleTab, newFile, navigate, openFile, reloadAll, saveAll, split, startWorkbench, dirtyDocs } from './workbench.js';
import { mountExplorer, newEntry, renameEntry, reveal } from './explorer.js';
import { mountFind, focusFind } from './find.js';
import { mountGit, branchesPopup, pushDialog, updateProject, showLog, fetchAll, resolveSimple } from './git.js';
import { mountTerminals, openTerminal, fitTerminals, hasTerminals, terminalFocused, terminalsMoved } from './terminal-panel.js';
import { mountProjects, showWelcome } from './projects.js';
import { openPalette, registerActions, allActions, runAction } from './palette.js';
import { duplicate, jetbrainsKeymap } from './keymap.js';
import { languages } from './languages.js';
import { startUpdates, updateSection } from './updates.js';
import { mountBreadcrumbs } from './breadcrumbs.js';
import { renameSymbol } from './rename.js';

hydrateIcons();
const shell = $('[data-app]');

// ---- Tool windows -------------------------------------------------------------------------------

// Tool windows moved into their own window, by 'side:name' or 'panel:name'.
const popped = new Map();
const focusPopped = (key) => {
    const opened = popped.get(key);
    opened?.win.focus();
    if (opened) setActiveDocument(opened.doc);
    return Boolean(opened);
};

const showView = (name, toggle = false) => {
    if (focusPopped(`side:${name}`)) return;
    const current = shell.dataset.view;
    const next = toggle && current === name && !shell.classList.contains('side-hidden') ? '' : name;
    shell.dataset.view = next;
    shell.classList.toggle('side-hidden', !next);
    $$('[data-activity]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.activity === next)));
    $$('[data-side-view]').forEach((section) => { section.hidden = section.dataset.sideView !== next; });
    if (next) $(`[data-side-view="${next}"] input, [data-side-view="${next}"] button`)?.focus({ preventScroll: true });
};
const showPanel = (name, toggle = false) => {
    if (focusPopped(`panel:${name}`)) return;
    const open = !shell.classList.contains('panel-hidden') && shell.dataset.panel === name;
    if (toggle && open) { shell.classList.add('panel-hidden'); activeEditor()?.view.focus(); return; }
    shell.dataset.panel = name;
    shell.classList.remove('panel-hidden');
    $$('[data-panel-tab]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.panelTab === name)));
    $$('[data-panel-view]').forEach((view) => { view.hidden = view.dataset.panelView !== name; });
    if (name === 'terminal') { if (!hasTerminals()) openTerminal(); else fitTerminals(); }
};
const panelNames = ['terminal', 'git'];
/** Moves a sidebar view or bottom panel view into a new window; closing that window puts it back. */
const detachTool = (kind, name) => {
    const key = `${kind}:${name}`;
    const node = name && $(`[data-${kind}-view="${name}"]`);
    if (!node || popped.has(key) || !canDetach()) return;
    const mark = document.createComment(key);
    const moved = () => { adopt(node); if (name === 'terminal') terminalsMoved(); };
    const titles = { explorer: 'Project', find: 'Find', git: kind === 'side' ? 'Commit' : 'Git log', terminal: 'Terminal' };
    const opened = openWindow(titles[name], () => {
        popped.delete(key);
        node.hidden = true;
        mark.replaceWith(node);
        moved();
        if (kind === 'side') showView(name); else showPanel(name);
    }, kind === 'side' ? { width: 420, height: 720 } : { width: 1000, height: 520 });
    if (!opened) return;
    popped.set(key, opened);
    node.replaceWith(mark);
    node.hidden = false;
    opened.doc.body.append(el('div.detached', {}, node));
    moved();
    if (kind === 'side') { showView(''); return; }
    const other = panelNames.find((item) => !popped.has(`panel:${item}`));
    if (other) showPanel(other); else shell.classList.add('panel-hidden');
};
if (!canDetach() && !isMobile()) $$('[data-detach-side], [data-detach-panel]').forEach((button) => { button.hidden = true; });
on('show-view', (name) => showView(name));
on('show-panel', (name) => showPanel(name));
// Open before showing, so an empty panel does not add a second tab.
on('terminal', (cwd) => { openTerminal(cwd); showPanel('terminal'); });
on('open-split', (path) => { split(undefined, 'row'); openFile(path); });

document.addEventListener('click', (event) => {
    const activity = event.target.closest('[data-activity]');
    if (activity) {
        if (activity.dataset.activity === 'terminal') showPanel('terminal', true);
        else if (activity.dataset.activity === 'log') showPanel('git', true);
        else showView(activity.dataset.activity, true);
    }
    const tab = event.target.closest('[data-panel-tab]');
    if (tab) showPanel(tab.dataset.panelTab);
    if (event.target.closest('[data-panel-close]')) shell.classList.add('panel-hidden');
    if (event.target.closest('[data-open-projects]')) showWelcome();
    if (event.target.closest('[data-open-settings]')) openSettings();
    if (event.target.closest('[data-search-everywhere]')) openPalette('all');
    if (event.target.closest('[data-side-close]')) showView('', false);
    if (event.target.closest('[data-detach-side]')) detachTool('side', shell.dataset.view);
    if (event.target.closest('[data-detach-panel]')) detachTool('panel', shell.dataset.panel);
    const action = event.target.closest('[data-action]');
    if (action) runAction(action.dataset.action);
    const more = event.target.closest('[data-toolbar-more]');
    if (more) showMenu(event, moreMenu(), more);
});

// Drag the sidebar edge or the panel edge to resize; the size is remembered.
const resizer = (handle, property, axis, min, max, invert = false) => {
    const saved = Number(localStorage.getItem(`codenow-${property}`));
    if (saved) shell.style.setProperty(`--${property}`, `${saved}px`);
    handle.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        const start = axis === 'x' ? event.clientX : event.clientY;
        const initial = parseFloat(getComputedStyle(shell).getPropertyValue(`--${property}`)) || min;
        const move = (pointer) => {
            const delta = (axis === 'x' ? pointer.clientX : pointer.clientY) - start;
            const size = Math.min(max(), Math.max(min, initial + (invert ? -delta : delta)));
            shell.style.setProperty(`--${property}`, `${size}px`);
            localStorage.setItem(`codenow-${property}`, String(size));
            fitTerminals();
        };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
        addEventListener('pointermove', move);
        addEventListener('pointerup', up);
    });
};
resizer($('[data-side-resize]'), 'side-width', 'x', 180, () => innerWidth * 0.6);
resizer($('[data-panel-resize]'), 'panel-height', 'y', 120, () => innerHeight * 0.8, true);

// ---- Actions and IDE shortcuts (JetBrains keymap) -------------------------------------------------------------------------------

const editor = () => activeEditor()?.view;
const withEditor = (command) => () => { const view = editor(); if (view) { command(view); view.focus(); } };

registerActions([
    { id: 'searchEverywhere', label: 'Search Everywhere', shortcut: 'Shift Shift', run: () => openPalette('all') },
    { id: 'gotoClass', label: 'Go to Class…', shortcut: 'Ctrl+N', run: () => openPalette('classes') },
    { id: 'gotoSymbol', label: 'Go to Symbol…', shortcut: 'Ctrl+Alt+Shift+N', run: () => openPalette('symbols') },
    { id: 'gotoFile', label: 'Go to File…', shortcut: 'Ctrl+Shift+N', run: () => openPalette('files') },
    { id: 'recentFiles', label: 'Recent Files', shortcut: 'Ctrl+E', run: () => openPalette('recent') },
    { id: 'findAction', label: 'Find Action…', shortcut: 'Ctrl+Shift+A', run: () => openPalette('actions') },
    { id: 'findInFiles', label: 'Find in Files…', shortcut: 'Ctrl+Shift+F', run: () => { showView('find'); focusFind(false, selectionText()); } },
    { id: 'replaceInFiles', label: 'Replace in Files…', shortcut: 'Ctrl+Shift+R', run: () => { showView('find'); focusFind(true, selectionText()); } },
    { id: 'saveAll', label: 'Save All', shortcut: 'Ctrl+S', run: () => saveAll(false, true) },
    { id: 'closeTab', label: 'Close Tab', shortcut: 'Ctrl+F4', run: () => { const tab = activeTab(); if (tab) closeTab(tab); } },
    { id: 'previousTab', label: 'Select Previous Tab', shortcut: 'Alt+Left', run: () => cycleTab(-1) },
    { id: 'nextTab', label: 'Select Next Tab', shortcut: 'Alt+Right', run: () => cycleTab(1) },
    { id: 'switcher', label: 'Switcher (recent files)', shortcut: 'Ctrl+Tab', run: () => openPalette('recent') },
    { id: 'back', label: 'Navigate Back', shortcut: 'Ctrl+Alt+Left', run: () => navigate(-1) },
    { id: 'forward', label: 'Navigate Forward', shortcut: 'Ctrl+Alt+Right', run: () => navigate(1) },
    { id: 'project', label: 'Project Tool Window', shortcut: 'Alt+1', run: () => showView('explorer', true) },
    { id: 'findView', label: 'Find Tool Window', shortcut: 'Alt+3', run: () => showView('find', true) },
    { id: 'commitView', label: 'Commit Tool Window', shortcut: 'Alt+0', run: () => showView('git', true) },
    { id: 'gitLog', label: 'Git Log Tool Window', shortcut: 'Alt+9', run: () => { showPanel('git', true); showLog({}); } },
    { id: 'terminal', label: 'Terminal Tool Window', shortcut: 'Alt+F12', run: () => showPanel('terminal', true) },
    { id: 'newTerminal', label: 'New Terminal Tab', shortcut: 'Ctrl+Shift+T', run: () => { showPanel('terminal'); openTerminal(); } },
    { id: 'hideTools', label: 'Hide All Tool Windows', shortcut: 'Ctrl+Shift+F12', run: () => { showView(''); shell.classList.add('panel-hidden'); } },
    { id: 'selectIn', label: 'Select in Project View', shortcut: 'Alt+F1', run: () => { const tab = activeTab(); if (tab?.path) reveal(tab.path); } },
    { id: 'newFile', label: 'New File…', shortcut: 'Alt+Insert', run: () => newEntry(false) },
    { id: 'newFolder', label: 'New Folder…', run: () => newEntry(true) },
    { id: 'rename', label: 'Rename…', shortcut: 'Shift+F6', run: () => { if (editor()?.hasFocus) { renameSymbol(); return; } const tab = activeTab(); if (tab?.path) renameEntry(tab.path); } },
    { id: 'reload', label: 'Reload All from Disk', shortcut: 'Ctrl+Alt+Y', run: () => reloadAll(true).then(() => emit('files-changed-external')) },
    { id: 'splitRight', label: 'Split Right', shortcut: 'Ctrl+\\', run: () => split(undefined, 'row') },
    { id: 'splitDown', label: 'Split Down', shortcut: 'Ctrl+Shift+\\', run: () => split(undefined, 'column') },
    { id: 'viewMode', label: 'Toggle View Mode (single window / panes)', run: () => updateSettings({ viewMode: settings().viewMode === 'panes' ? 'tabs' : 'panes' }) },
    { id: 'settings', label: 'Settings…', shortcut: 'Ctrl+Alt+S', run: () => openSettings() },
    { id: 'projects', label: 'Open Project…', run: () => showWelcome() },
    { id: 'commit', label: 'Git: Commit…', shortcut: 'Ctrl+K', run: () => { showView('git'); $('[data-side-view="git"] textarea', activeDocument())?.focus(); } },
    { id: 'push', label: 'Git: Push…', shortcut: 'Ctrl+Shift+K', run: () => pushDialog() },
    { id: 'update', label: 'Git: Update Project…', shortcut: 'Ctrl+T', run: () => updateProject() },
    { id: 'fetch', label: 'Git: Fetch', run: () => fetchAll() },
    { id: 'branches', label: 'Git: Branches…', shortcut: 'Ctrl+Shift+`', run: () => branchesPopup() },
    { id: 'resolveSimple', label: 'Git: Resolve Simple Conflicts', run: () => resolveSimple() },
    { id: 'fileHistory', label: 'Git: Show History for Current File', run: () => { const tab = activeTab(); if (tab?.path) emit('file-history', tab.path); } },
    { id: 'fileDiff', label: 'Git: Show Diff for Current File', run: () => { const tab = activeTab(); if (tab?.path) emit('file-diff', tab.path); } },
    { id: 'nextDiff', label: 'Next Difference', shortcut: 'F7', run: () => activeTab()?.diff?.next() },
    { id: 'previousDiff', label: 'Previous Difference', shortcut: 'Shift+F7', run: () => activeTab()?.diff?.previous() },
    { id: 'compareRevision', label: 'Git: Compare Current File with Branch or Revision…', run: () => { const tab = activeTab(); if (tab?.path) emit('file-compare', tab.path); } },
    { id: 'compareClipboard', label: 'Compare Current File with Clipboard', run: () => { const tab = activeTab(); if (tab?.path) emit('file-clipboard', tab.path); } },
    { id: 'rollbackFile', label: 'Git: Rollback Current File…', shortcut: 'Ctrl+Alt+Z', run: () => { const tab = activeTab(); if (tab?.path) emit('file-rollback', tab.path); } },
    { id: 'zoomIn', label: 'Increase Font Size', shortcut: 'Ctrl+=', run: () => updateSettings({ fontSize: settings().fontSize + 1 }) },
    { id: 'zoomOut', label: 'Decrease Font Size', run: () => updateSettings({ fontSize: settings().fontSize - 1 }) },
    { id: 'wrap', label: 'Toggle Soft Wrap', run: () => updateSettings({ wordWrap: !settings().wordWrap }) },
    { id: 'theme', label: 'Toggle Dark/Light Theme', run: () => updateSettings({ theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark' }) },
]);

const selectionText = () => {
    const view = editor();
    if (!view) return '';
    const { from, to } = view.state.selection.main;
    return view.state.sliceDoc(from, to);
};

const codeNames = { Backquote: '`', Backslash: '\\', Equal: '=', Minus: '-', Slash: '/', Insert: 'Insert', Tab: 'Tab', Escape: 'Esc' };
const comboOf = (event) => {
    let key = event.code.startsWith('Key') ? event.code.slice(3) : event.code.startsWith('Digit') ? event.code.slice(5) :
        event.code.startsWith('Arrow') ? event.code.slice(5) : codeNames[event.code] ?? event.key;
    if (/^F\d+$/.test(event.code)) key = event.code;
    return [(event.ctrlKey || event.metaKey) && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', key].filter(Boolean).join('+');
};
// Editor-level keys that must stay with CodeMirror even though an action shares the combo elsewhere.
const editorOwned = new Set(['Ctrl+=']);

// Editor commands that only exist as JetBrains key bindings.
const binding = (key) => (view) => jetbrainsKeymap.find((item) => item.key === key).run(view);

registerActions([
    { id: 'undo', label: 'Undo', run: withEditor(undo) },
    { id: 'redo', label: 'Redo', run: withEditor(redo) },
    { id: 'find', label: 'Find…', run: withEditor(openSearchPanel) },
    { id: 'replace', label: 'Replace…', run: () => { const view = editor(); if (view) binding('Mod-r')(view); } },
    { id: 'reformat', label: 'Reformat Code', run: withEditor(binding('Mod-Alt-l')) },
    { id: 'commentLine', label: 'Comment Line', run: withEditor(toggleComment) },
    { id: 'gotoLine', label: 'Go to Line…', run: () => { const view = editor(); if (view) gotoLine(view); } },
    { id: 'newTab', label: 'New Untitled File', run: () => newFile() },
    { id: 'toggleBookmark', label: 'Toggle Bookmark', shortcut: 'F11', run: withEditor(toggleBookmark) },
    { id: 'mnemonicBookmark', label: 'Toggle Bookmark with Mnemonic…', shortcut: 'Ctrl+F11', run: () => { const view = editor(); if (view) chooseMnemonic(view); } },
    { id: 'bookmarks', label: 'Bookmarks…', shortcut: 'Shift+F11', run: () => showBookmarks() },
    { id: 'expandAll', label: 'Expand All', run: withEditor(unfoldAll) },
    { id: 'collapseAll', label: 'Collapse All', run: withEditor(collapseAll) },
    { id: 'collapseDocs', label: 'Collapse Doc Comments', run: withEditor(collapseDocs) },
]);

// ---- Toolbar -------------------------------------------------------------------------------

// Phones hide the [data-wide] buttons, so the menu offers them too.
const moreMenu = () => {
    const wide = isMobile() ? $$('.titlebar [data-wide][data-action]').map((button) => button.dataset.action) : [];
    return [...wide, 'findAction', 'recentFiles', 'gotoFile', 'gotoLine', 'wrap', 'newTab', 'bookmarks', 'expandAll', 'collapseAll', 'collapseDocs'].map((id) => {
        const action = allActions().find((item) => item.id === id);
        return action && { label: action.label, shortcut: action.shortcut, run: action.run };
    });
};
const updateHistoryButtons = () => {
    const state = activeEditor()?.view.state;
    $('[data-action="undo"]').disabled = !state || !undoDepth(state);
    $('[data-action="redo"]').disabled = !state || !redoDepth(state);
};
on('cursor', updateHistoryButtons);
on('active', updateHistoryButtons);
on('dirty', updateHistoryButtons);
updateHistoryButtons();
// The toolbar must not take focus from the editor (nor close a phone's keyboard).
$('.titlebar').addEventListener('pointerdown', (event) => { if (event.target.closest('[data-action]')) event.preventDefault(); });

// ---- Phones: gestures -------------------------------------------------------------------------------

// Double tap on an empty part of the titlebar or a tab bar: Search Everywhere.
let lastTap = -Infinity;
document.addEventListener('click', (event) => {
    if (!isMobile() || !app.project || !event.target.closest('.titlebar, .pane-head') || event.target.closest('button, .tab')) return;
    if (event.timeStamp - lastTap < 400) { lastTap = -Infinity; openPalette('all'); } else lastTap = event.timeStamp;
});
// Swipe right from the left edge: the Project tool window.
let swipe = null;
document.addEventListener('touchstart', (event) => {
    const [touch] = event.touches;
    swipe = event.touches.length === 1 && touch.clientX < 32 && isMobile() && app.project ? { x: touch.clientX, y: touch.clientY } : null;
}, { passive: true });
document.addEventListener('touchmove', (event) => {
    const [touch] = event.touches;
    if (swipe && touch.clientX - swipe.x > 70 && Math.abs(touch.clientY - swipe.y) < 60) { swipe = null; showView('explorer'); }
}, { passive: true });

let lastShift = 0;
const onKeyDown = (event) => {
    const doc = event.currentTarget;
    if (event.key === 'Shift' || event.repeat) return;
    lastShift = 0;
    const combo = comboOf(event);
    if (editorOwned.has(combo) && editor()?.hasFocus) return;
    // Ctrl+digit jumps only when that bookmark exists.
    if (/^Ctrl\+\d$/.test(combo) && app.project && !doc.querySelector('dialog[open]') && jumpToMnemonic(combo.at(-1))) { event.preventDefault(); event.stopPropagation(); return; }
    const action = allActions().find((item) => item.shortcut === combo);
    if (!action || !app.project && !['settings', 'searchEverywhere', 'projects'].includes(action.id)) {
        if (event.key === 'Escape' && !doc.querySelector('dialog[open]') && !editor()?.hasFocus && activeEditor() && !terminalFocused()) activeEditor().view.focus();
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    action.run();
};
const onKeyUp = (event) => {
    if (event.key !== 'Shift') return;
    const now = Date.now();
    if (now - lastShift < 400 && app.project && !event.currentTarget.querySelector('dialog[open]')) { lastShift = 0; openPalette('all'); } else lastShift = now;
};
eachDocument((doc) => {
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('keyup', onKeyUp);
});

// ---- Status bar -------------------------------------------------------------------------------

mountBreadcrumbs($('.statusbar'));
const cursorInfo = $('[data-status-cursor]');
const languageInfo = $('[data-status-language]');
const updateCursor = (handle) => {
    if (!handle) { cursorInfo.textContent = ''; languageInfo.textContent = ''; return; }
    const { state } = handle.view;
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    const selected = state.selection.ranges.reduce((total, range) => total + range.to - range.from, 0);
    cursorInfo.textContent = `${line.number}:${head - line.from + 1}${selected ? ` (${selected} chars)` : ''}${state.selection.ranges.length > 1 ? ` · ${state.selection.ranges.length} carets` : ''}`;
    languageInfo.textContent = handle.language.name;
};
on('cursor', updateCursor);
on('active', ({ editor: handle, tab } = {}) => {
    updateCursor(handle);
    // Phones: opening a file returns to the editor.
    if (tab && isMobile() && shell.dataset.view) showView('');
});
cursorInfo.addEventListener('click', () => editor() && gotoLine(editor()));
$('[data-status-indent]').addEventListener('click', openSettings);
const indentInfo = () => { $('[data-status-indent]').textContent = settings().indentWithTabs ? `Tab ${settings().tabSize}` : `${settings().tabSize} spaces`; };
indentInfo();
document.addEventListener('settingschange', indentInfo);
on('project', (project) => {
    $('[data-project-name]').textContent = project.name;
    $('[data-status-target]').textContent = project.kind === 'ssh' ? `SSH: ${app.connection.username}@${app.connection.host}` : 'Local';
});

addEventListener('beforeunload', (event) => { if (dirtyDocs().length) { event.preventDefault(); saveAll(true); } });

// ---- Settings -------------------------------------------------------------------------------

function openSettings() {
    const s = settings();
    const field = (label, input, hint) => el('label.field', {}, el('span', {}, label), input, hint ? el('small.muted', {}, hint) : null);
    const select = (name, options) => el('select.in', { name }, options.map(([value, label]) => el('option', { value, selected: String(s[name]) === String(value) }, label)));
    const check = (name, label) => el('label.check', {}, el('input', { type: 'checkbox', name, checked: s[name] }), ` ${label}`);
    const number = (name, min, max, step = 1) => el('input.in', { type: 'number', name, min: String(min), max: String(max), step: String(step), value: String(s[name]) });
    modal('Settings', (close) => {
        const form = el('form.modal-body.settings', {
            onchange: (event) => {
                const input = event.target;
                if (!input.name) return;
                const value = input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value;
                updateSettings({ [input.name]: value });
            },
            onsubmit: (event) => { event.preventDefault(); close(); },
        },
        el('h3', {}, 'Appearance'),
        field('Theme', select('theme', themes.map(({ id, label }) => [id, label]))),
        field('Editor font', el('input.in', { name: 'fontFamily', value: s.fontFamily, placeholder: "'JetBrains Mono', monospace" }), 'Any installed font; empty uses the system monospace font.'),
        field('Font size', number('fontSize', 8, 40), 'Pinch with two fingers on the editor to zoom on a phone.'),
        field('Line height', number('lineHeight', 1, 3, 0.1)),
        el('h3', {}, 'Editor'),
        field('Keymap', select('keymap', [['jetbrains', 'JetBrains (IntelliJ IDEA)'], ['default', 'CodeMirror default']])),
        field('View mode', select('viewMode', [['tabs', 'Single window with tabs'], ['panes', 'Split panes']]), 'Panes: split right or down from a tab, and drag the gutters between them.'),
        field('Tab size', number('tabSize', 1, 8)),
        check('indentWithTabs', 'Indent with tabs'), check('wordWrap', 'Soft-wrap lines'), check('lineNumbers', 'Line numbers'), check('whitespace', 'Show whitespace'), check('rainbowBrackets', 'Rainbow brackets'),
        field('Phone key row', select('extraKeys', [['auto', 'On phones'], ['always', 'Always'], ['never', 'Never']])),
        el('h3', {}, 'Files'),
        field('Autosave', select('autosave', [['focus', 'When the window loses focus (JetBrains)'], ['delay', 'After a short delay'], ['off', 'Off']])),
        updateSection(),
        el('h3', {}, 'Git'),
        field('Auto fetch every (minutes)', number('autoFetch', 0, 120), '0 turns auto fetch off.'),
        field('Update project with', select('updateMethod', [['merge', 'Merge'], ['rebase', 'Rebase']])),
        check('autoResolve', 'Resolve simple conflicts automatically after merge, rebase, pull and unstash'),
        el('h3', {}, 'Keymap reference'),
        el('table.keys', {}, el('tbody', {}, [...allActions().filter((action) => action.shortcut), ...editorKeys].map((action) => el('tr', {}, el('td', {}, action.label), el('td', {}, el('kbd', {}, action.shortcut)))))),
        el('p.muted', {}, `Bundled languages (${languages.length - 1}): ${languages.filter((language) => language.id !== 'text').map((language) => language.name).join(', ')}.`),
        el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => { updateSettings(defaults); close(); } }, 'Reset to defaults'), el('button.btn.pri', { type: 'submit' }, 'Done')));
        return form;
    }, { wide: true });
}
const editorKeys = [
    ['Duplicate line or selection', 'Ctrl+D'], ['Delete line', 'Ctrl+Y'], ['Go to definition', 'Ctrl+B / Ctrl+click'], ['Parameter info', 'Ctrl+P'], ['Rename symbol (in the editor)', 'Shift+F6'], ['Extend selection', 'Ctrl+W'], ['Shrink selection', 'Ctrl+Shift+W'],
    ['Move line up/down', 'Alt+Shift+Up/Down'], ['Move statement up/down', 'Ctrl+Shift+Up/Down'], ['Comment line', 'Ctrl+/'], ['Comment block', 'Ctrl+Shift+/'],
    ['Find', 'Ctrl+F'], ['Replace', 'Ctrl+R'], ['Find next/previous', 'F3 / Shift+F3'], ['Go to line', 'Ctrl+G'], ['Add next occurrence', 'Alt+J'],
    ['Remove last occurrence', 'Alt+Shift+J'], ['Select all occurrences', 'Ctrl+Alt+Shift+J'], ['Toggle case', 'Ctrl+Shift+U'], ['Join lines', 'Ctrl+Shift+J'],
    ['Basic completion', 'Ctrl+Space'], ['Start new line', 'Shift+Enter'], ['New line above', 'Ctrl+Alt+Enter'], ['Complete statement', 'Ctrl+Shift+Enter'],
    ['Matching brace', 'Ctrl+Shift+M'], ['Fold / unfold', 'Ctrl+- / Ctrl+='], ['Fold all / unfold all', 'Ctrl+Shift+- / Ctrl+Shift+='], ['Fold selection', 'Ctrl+.'], ['Fold code block', 'Ctrl+Shift+.'], ['Jump to digit bookmark', 'Ctrl+0…9'],
    ['Reformat (re-indent)', 'Ctrl+Alt+L'], ['Auto-indent lines', 'Ctrl+Alt+I'], ['Redo', 'Ctrl+Shift+Z'], ['Add caret (column select)', 'Alt+drag'],
].map(([label, shortcut]) => ({ label, shortcut }));

// ---- Phones: key row and pinch zoom -------------------------------------------------------------------------------

const keyRow = $('[data-extra-keys]');
const keyItems = [
    ['Esc', '\x1b', () => closeCompletion(editor())],
    ['Tab', '\t', () => indentMore(editor())],
    ['←', '\x1b[D', () => cursorCharLeft(editor())],
    ['↑', '\x1b[A', () => cursorLineUp(editor())],
    ['↓', '\x1b[B', () => cursorLineDown(editor())],
    ['→', '\x1b[C', () => cursorCharRight(editor())],
    // Keyboard-only features; the fourth field: it opens its own UI, so the editor is not refocused.
    ['Search', null, () => runAction('searchEverywhere'), true], ['Recent', null, () => runAction('recentFiles'), true],
    ['Actions', null, () => runAction('findAction'), true], ['Def', null, () => runAction('gotoDeclaration'), true],
    ['Extend', null, () => binding('Mod-w')(editor())], ['Shrink', null, () => binding('Mod-Shift-w')(editor())],
    ...['{', '}', '(', ')', '[', ']', ';', ':', '"', "'", '=', '<', '>', '/', '\\', '|', '&', '$', '#', '_', '-', '+', '*', '!', '`'].map((char) => [char, char, null]),
    ['↶', null, () => undo(editor())], ['↷', null, () => redo(editor())], ['Find', null, () => openSearchPanel(editor())],
    ['//', null, () => toggleComment(editor())], ['Dup', null, () => duplicate(editor())], ['Line', null, () => selectLine(editor())],
    ['Complete', null, () => startCompletion(editor())], ['Save', null, () => saveAll(false, true)],
];
keyRow.append(...keyItems.map(([label, sequence, command, ownUi]) => el('button.key', { type: 'button', tabindex: '-1', 'aria-label': label,
    onpointerdown: (event) => event.preventDefault(),
    onclick: () => {
        if (ownUi) { command(); return; }
        const view = editor();
        if (!view) return;
        if (command) command();
        else if (sequence) view.dispatch(view.state.replaceSelection(sequence), { scrollIntoView: true, userEvent: 'input.type' });
        view.focus();
    } }, label)));
const updateKeyRow = () => {
    const mode = settings().extraKeys;
    // A focused terminal shows its own key row.
    const typing = Boolean(editor()?.hasFocus) && !terminalFocused();
    keyRow.hidden = mode === 'never' || !typing || (mode === 'auto' && !isMobile() && !matchMedia('(pointer: coarse)').matches);
    if (globalThis.visualViewport) keyRow.style.bottom = `${Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop)}px`;
};
document.addEventListener('focusin', updateKeyRow);
document.addEventListener('focusout', () => setTimeout(updateKeyRow, 100));
globalThis.visualViewport?.addEventListener('resize', updateKeyRow);
document.addEventListener('settingschange', updateKeyRow);

let pinch = null;
const distance = ({ touches: [a, b] }) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
document.addEventListener('touchstart', (event) => {
    if (event.touches.length === 2 && event.target.closest?.('.cm-editor')) pinch = { distance: distance(event) || 1, size: settings().fontSize };
}, { passive: true });
document.addEventListener('touchmove', (event) => {
    if (!pinch || event.touches.length !== 2) return;
    event.preventDefault();
    updateSettings({ fontSize: pinch.size * distance(event) / pinch.distance }, false);
}, { passive: false });
document.addEventListener('touchend', (event) => { if (pinch && event.touches.length < 2) { pinch = null; updateSettings({}); } });

// ---- Start -------------------------------------------------------------------------------

mountExplorer($('[data-side-view="explorer"]'));
mountFind($('[data-side-view="find"]'));
mountGit($('[data-side-view="git"]'), $('[data-panel-view="git"]'), $('[data-status-branch]'));
mountTerminals($('[data-panel-view="terminal"]'));
on('project', async () => {
    await startWorkbench($('[data-workbench]'));
    if (!isMobile()) showView(shell.dataset.view || 'explorer');
});
showView(isMobile() ? '' : 'explorer');
shell.classList.add('panel-hidden');
mountProjects($('[data-welcome]'));
if (!native) document.documentElement.classList.add('browser-preview');
startUpdates();
