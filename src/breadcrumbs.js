/* Contract: the status bar's code path (JetBrains breadcrumbs): project › folders › file › namespace › class › function › variable at the cursor. */
import { codePath } from '@alijvhr/ide-editor';
import { EditorView } from '@codemirror/view';
import { join } from './backend.js';
import { app, isMobile, relative } from './state.js';
import { el, emit, on, showMenu } from './ui.js';
import { activeTab } from './workbench.js';

const host = el('nav.crumbs', { 'aria-label': 'Code path' });
let timer;
let shown = null;

const goTo = (view, pos) => {
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    view.focus();
};

const crumb = (label, props = {}) => el('button.crumb', { type: 'button', ...props }, label);

const render = () => {
    const tab = activeTab();
    const editor = shown && tab?.editor === shown ? shown : null;
    if (!editor) { host.replaceChildren(); return; }
    const { view } = editor;
    const symbols = codePath(view.state, view.state.selection.main.head, editor.language.id).map((symbol) => crumb(symbol.name, {
        title: `${symbol.kind} ${symbol.name}`,
        onclick: () => goTo(view, symbol.from),
        oncontextmenu: (event) => symbol.siblings.length > 1 && showMenu(event, symbol.siblings.map((other) => ({ label: other.name, shortcut: other.kind, run: () => goTo(view, other.from) }))),
    }));
    const parts = tab.path ? relative(tab.path).split('/') : [tab.title];
    const file = crumb(parts.pop());
    let dir = app.root;
    const folders = parts.map((name) => {
        dir = join(dir, name);
        const path = dir;
        return crumb(name, { onclick: () => emit('reveal', path) });
    });
    const items = isMobile() ? [file, ...symbols.slice(-2)] : [crumb(app.project?.name ?? ''), ...folders, file, ...symbols];
    host.replaceChildren(...items);
    // Too long: drop from the left behind an ellipsis.
    for (let ellipsis = null; host.scrollWidth > host.clientWidth && items.length > 1;) {
        items.shift().remove();
        if (!ellipsis) host.prepend(ellipsis = el('span.crumb', {}, '…'));
    }
};

const schedule = (editor) => {
    shown = editor ?? null;
    clearTimeout(timer);
    timer = setTimeout(render, 100);
};

export const mountBreadcrumbs = (statusbar) => {
    statusbar.querySelector('.spacer').before(host);
    on('cursor', schedule);
    on('active', ({ editor } = {}) => schedule(editor));
    addEventListener('resize', () => schedule(shown));
};
