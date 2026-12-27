/* Contract: the project's bookmarks: kept per project in localStorage, shared by every open editor of a file, the mnemonic chooser and the Bookmarks list. */
import { ViewPlugin } from '@codemirror/view';
import { bookmarks, setBookmarks, toggleBookmark } from '@alijvhr/ide-editor';
import { app, relative } from './state.js';
import { el, iconButton, modal } from './ui.js';
import { openFile } from './workbench.js';

const key = () => `codenow-bookmarks-${app.project?.id}`;
const views = new Set();

/** [{ path, line, mnemonic, text }] of the open project, by path and line. */
export const listBookmarks = () => {
    try { return JSON.parse(localStorage.getItem(key()) ?? '[]'); } catch { return []; }
};

const save = (list, source) => {
    list.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
    try { localStorage.setItem(key(), JSON.stringify(list)); } catch { /* kept in the open editors */ }
    for (const view of views) if (view !== source) setBookmarks(view, list.filter((mark) => mark.path === view.dom.dataset.path));
};

/** The editor extension for the file at `path`. */
export const projectBookmarks = (path) => {
    let own = null;
    return [
        ViewPlugin.define((view) => { own = view; views.add(view); return { destroy: () => views.delete(view) }; }),
        bookmarks({
            initial: listBookmarks().filter((mark) => mark.path === path),
            onChange: (marks) => {
                const file = own.dom.dataset.path;
                const taken = new Set(marks.map((mark) => mark.mnemonic).filter(Boolean));
                const rest = listBookmarks().filter((mark) => mark.path !== file && !taken.has(mark.mnemonic));
                // Not during the editor's own update: other views are dispatched to.
                queueMicrotask(() => save([...rest, ...marks.map((mark) => ({ path: file, ...mark }))], own));
            },
        }),
    ];
};

const open = (mark) => openFile(mark.path, { line: mark.line });

export const jumpToMnemonic = (mnemonic) => {
    const mark = listBookmarks().find((item) => item.mnemonic === mnemonic);
    if (mark) open(mark);
    return Boolean(mark);
};

export const chooseMnemonic = async (view) => {
    const used = new Set(listBookmarks().map((mark) => mark.mnemonic));
    const choice = await modal('Bookmark mnemonic', (close) => el('div.modal-body', {
        onkeydown: (event) => { if (/^[0-9a-z]$/i.test(event.key)) { event.preventDefault(); close(event.key.toUpperCase()); } },
    }, el('p.muted', {}, 'Press a digit or a letter. Highlighted ones are in use and move here. Ctrl+digit jumps to a digit.'),
    el('div.mnemonics', {}, [...'1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((char, index) => el('button.chip', {
        type: 'button', autofocus: index === 0, 'aria-pressed': used.has(char) ? 'true' : undefined, onclick: () => close(char),
    }, char)))));
    if (choice) toggleBookmark(view, choice);
    view.focus();
};

export const showBookmarks = () => modal('Bookmarks', (close) => {
    const body = el('div.modal-body');
    const render = () => {
        const list = listBookmarks();
        const remove = (mark) => { save(list.filter((item) => item !== mark)); render(); body.querySelector('.result')?.focus(); };
        body.replaceChildren(list.length ? el('ul.bookmark-list', {}, list.map((mark) => el('li', {},
            el('kbd', {}, mark.mnemonic || '·'),
            el('button.result', {
                type: 'button', onclick: () => { close(); open(mark); },
                onkeydown: (event) => { if (event.key === 'Delete') remove(mark); },
            }, el('span.muted', {}, `${relative(mark.path)}:${mark.line}`), el('code', {}, mark.text)),
            iconButton('x', `Delete bookmark ${relative(mark.path)}:${mark.line}`, () => remove(mark))))) :
            el('p.muted', {}, 'No bookmarks yet. F11 bookmarks the current line.'));
    };
    render();
    queueMicrotask(() => body.querySelector('.result')?.focus());
    return body;
}, { wide: true });
