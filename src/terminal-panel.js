/* Contract: terminal tabs in the bottom panel: xterm.js over a local PTY (desktop) or an SSH PTY channel, started in the project folder. */
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { terminal as backend } from './backend.js';
import { app, relative } from './state.js';
import { el, on, iconButton, toast } from './ui.js';
import { isDark, settings } from './settings.js';

let tabsBar;
let body;
const terminals = [];
let active = null;
let count = 0;

const theme = () => isDark() ?
    { background: '#1e1f22', foreground: '#bcbec4', cursor: '#ced0d6', selectionBackground: '#214283' } :
    { background: '#ffffff', foreground: '#080808', cursor: '#000000', selectionBackground: '#a6d2ff' };

const decode = (data) => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));

const select = (item) => {
    active = item;
    for (const other of terminals) other.el.hidden = other !== item;
    renderTabs();
    requestAnimationFrame(() => { item.fit.fit(); item.term.focus(); });
};

const renderTabs = () => tabsBar.replaceChildren(...terminals.map((item) => el('div.tab', { role: 'tab', 'aria-selected': String(item === active), onclick: () => select(item) },
    el('span.tab-name', {}, item.title), iconButton('x', `Close ${item.title}`, (event) => { event.stopPropagation(); close(item); }, { tabindex: '-1' }))),
iconButton('plus', 'New terminal', () => openTerminal()));

const close = (item) => {
    backend.close(item.id).catch(() => {});
    item.term.dispose();
    item.el.remove();
    terminals.splice(terminals.indexOf(item), 1);
    if (active === item) active = terminals.at(-1) ?? null;
    if (active) select(active); else renderTabs();
};

/** Opens a terminal in `cwd` (default: project root). */
export const openTerminal = async (cwd = app.root) => {
    if (!app.target) return;
    const id = `term-${Date.now()}-${++count}`;
    const term = new Terminal({ fontFamily: settings().fontFamily || 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace', fontSize: settings().fontSize - 1, theme: theme(), cursorBlink: true, scrollback: 5000, allowProposedApi: false });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const node = el('div.terminal-host');
    body.append(node);
    const item = { id, term, fit, el: node, title: cwd === app.root ? `${app.project.name}` : relative(cwd) };
    terminals.push(item);
    term.open(node);
    select(item);
    fit.fit();
    term.onData((data) => backend.input(id, data).catch(() => {}));
    term.onResize(({ cols, rows }) => backend.resize(id, cols, rows).catch(() => {}));
    try {
        await backend.start(app.target, cwd, id, term.cols, term.rows, (event) => {
            if (event.kind === 'output') term.write(decode(event.data));
            if (event.kind === 'error') term.write(`\r\n\x1b[31m${event.message}\x1b[0m\r\n`);
            if (event.kind === 'closed') term.write('\r\n\x1b[2m[process ended]\x1b[0m\r\n');
        });
    } catch (error) {
        term.write(`\x1b[31m${error?.message ?? error}\x1b[0m\r\n`);
        toast(String(error?.message ?? error), 'error');
    }
};

export const fitTerminals = () => active && requestAnimationFrame(() => active.fit.fit());
export const hasTerminals = () => terminals.length > 0;

/** Sends text (e.g. from the phone key row) to the active terminal. */
export const typeInTerminal = (text) => { if (active) backend.input(active.id, text).catch(() => {}); };
export const terminalFocused = () => Boolean(active && body.contains(document.activeElement));

export const mountTerminals = (container) => {
    tabsBar = el('div.tabbar.terminal-tabs', { role: 'tablist', 'aria-label': 'Terminals' });
    body = el('div.terminal-body');
    container.append(tabsBar, body);
    renderTabs();
    new ResizeObserver(fitTerminals).observe(body);
    document.addEventListener('settingschange', () => terminals.forEach((item) => { item.term.options.theme = theme(); item.term.options.fontSize = settings().fontSize - 1; item.fit.fit(); }));
    on('project', () => [...terminals].forEach(close));
};
