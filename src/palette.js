/* Contract: Search Everywhere (Shift Shift), Go to Class (Ctrl+N) / Symbol (Ctrl+Alt+Shift+N), Go to File (Ctrl+Shift+N), Recent Files (Ctrl+E) and Find Action (Ctrl+Shift+A). */
import { join } from './backend.js';
import { activeDocument, app, relative } from './state.js';
import { el } from './ui.js';
import { openFile, recentFiles } from './workbench.js';
import { fuzzy, projectFiles } from './project-files.js';
import { projectSymbols } from './project-symbols.js';

const actions = [];
export const registerActions = (list) => actions.push(...list);
export const runAction = (id) => actions.find((action) => action.id === id)?.run();
export const allActions = () => actions;

const classKinds = new Set(['class', 'interface', 'trait', 'enum', 'struct', 'type']);
const modes = { all: 'All', classes: 'Classes', files: 'Files', symbols: 'Symbols', actions: 'Actions', recent: 'Recent' };
let dialog;

export const openPalette = async (mode = 'all', initial = '') => {
    dialog?.remove();
    let current = mode;
    let selected = 0;
    let items = [];
    let symbols = [];
    const input = el('input.in.palette-input', { type: 'search', value: initial, placeholder: mode === 'actions' ? 'Type an action name' : 'Type a file or symbol name, action, or :line', 'aria-label': 'Search', spellcheck: 'false', autocomplete: 'off' });
    const list = el('ul.palette-list', { role: 'listbox' });
    const tabs = el('div.palette-tabs', { role: 'tablist' }, Object.entries(modes).map(([key, label]) =>
        el('button.chip', { type: 'button', role: 'tab', 'aria-selected': String(key === current), onclick: () => { current = key; update(); input.focus(); } }, label)));
    dialog = el('dialog.palette', { 'aria-label': 'Search everywhere' }, tabs, input, list);
    activeDocument().body.append(dialog);
    dialog.showModal();
    dialog.addEventListener('close', () => dialog?.remove());
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    const files = app.root ? await projectFiles().catch(() => []) : [];

    const pick = async (item) => {
        dialog.close();
        if (item) await item.run();
    };
    const update = () => {
        tabs.querySelectorAll('button').forEach((button, index) => button.setAttribute('aria-selected', String(Object.keys(modes)[index] === current)));
        const query = input.value.trim();
        const [name, line] = query.split(':');
        const fileItems = (paths) => paths.map((path) => ({ label: path.split('/').pop(), detail: path, kind: 'file', run: () => openFile(join(app.root, path), { line: Number(line) || undefined }) }));
        const actionItems = actions.filter((action) => !action.hidden).map((action) => ({ label: action.label, detail: action.shortcut ?? '', kind: 'action', run: action.run }));
        const symbolItems = (list) => list.map((symbol) => ({ label: symbol.name, detail: `${symbol.path}:${symbol.line}`, kind: 'symbol', icon: classKinds.has(symbol.kind) ? '🅒' : '🅵', run: () => openFile(join(app.root, symbol.path), { line: symbol.line, col: symbol.col }) }));
        let pool;
        if (current === 'files') pool = fileItems(files);
        else if (current === 'classes') pool = symbolItems(symbols.filter((symbol) => classKinds.has(symbol.kind)));
        else if (current === 'symbols') pool = symbolItems(symbols);
        else if (current === 'actions') pool = actionItems;
        else if (current === 'recent') pool = fileItems(recentFiles().map(relative));
        else pool = [...fileItems(files), ...(name ? symbolItems(symbols) : []), ...actionItems];
        const scored = pool.map((item) => ({ item, score: fuzzy(name ?? '', item.kind === 'file' ? item.detail : item.label) })).filter((entry) => entry.score >= 0);
        if (name || current !== 'recent') scored.sort((a, b) => b.score - a.score);
        if (!name && /^:\d+$/.test(query)) items = [{ label: `Go to line ${line}`, detail: '', kind: 'action', run: () => { const tab = recentFiles()[0]; if (tab) openFile(tab, { line: Number(line) }); } }];
        else items = scored.slice(0, 80).map((entry) => entry.item);
        selected = 0;
        list.replaceChildren(...items.map((item, index) => el('li', { role: 'option', 'aria-selected': String(index === selected), onclick: () => pick(item) },
            el('span.kind', {}, item.icon ?? (item.kind === 'file' ? '📄' : '⚡')), el('span.label', {}, item.label), el('span.detail', {}, item.detail))));
        if (!items.length) list.append(el('li.muted', {}, 'Nothing found'));
    };
    input.addEventListener('input', update);
    input.addEventListener('keydown', (event) => {
        const move = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[event.key];
        if (move) {
            event.preventDefault();
            selected = Math.max(0, Math.min(items.length - 1, selected + move));
            [...list.children].forEach((node, index) => node.setAttribute('aria-selected', String(index === selected)));
            list.children[selected]?.scrollIntoView({ block: 'nearest' });
        }
        if (event.key === 'Enter') { event.preventDefault(); pick(items[selected]); }
        if (event.key === 'Tab') {
            event.preventDefault();
            const keys = Object.keys(modes);
            current = keys[(keys.indexOf(current) + (event.shiftKey ? -1 : 1) + keys.length) % keys.length];
            update();
        }
    });
    update();
    input.focus();
    input.select();
    // The index can take a while on a big project: list files first, add symbols when ready.
    const opened = dialog;
    if (app.root) projectSymbols().then((found) => { symbols = found; if (opened.open) update(); }).catch(() => {});
};
