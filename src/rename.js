/* Contract: Shift+F6 rename refactoring: ask the new name, preview the usages (this file, then the project), apply them. */
import { languageFor, renameTarget, replaceInText, usagesInText } from '@alijvhr/ide-editor';
import { fs, run, join } from './backend.js';
import { projectFiles } from './project-files.js';
import { app, relative } from './state.js';
import { askText, busy, el, emit, modal, toast } from './ui.js';
import { activeTab, openDocs, saveDoc } from './workbench.js';

const families = [['javascript', 'typescript', 'html'], ['c', 'cpp']];
const related = (path, id) => {
    const other = languageFor(path).id;
    return other === id || families.some((family) => family.includes(id) && family.includes(other));
};

/** Project files that mention `name` as a word. */
const candidates = async (name) => {
    const git = await run(app.target, app.root, ['git', 'grep', '-z', '-l', '-I', '--untracked', '--no-color', '-w', '-F', '-e', name]).catch(() => null);
    if (git && (git.code === 0 || (git.code === 1 && !git.stderr))) return git.stdout.split('\0').filter(Boolean);
    // shortcut: without git every file of the language is read; fine for the small folders that have no git.
    return projectFiles();
};

const collect = async (editor, path, target) => {
    const { view } = editor;
    const current = view.state.doc;
    const rows = target.ranges.map(({ from, to }) => {
        const line = current.lineAt(from);
        return { path, from, to, line: line.number, col: from - line.from + 1, length: to - from, text: line.text };
    });
    const files = new Map([[path, { editor, doc: current }]]);
    if (target.local) return { rows, files };
    const id = editor.language.id;
    for (const relativePath of (await candidates(target.name)).filter((item) => related(item, id))) {
        const full = join(app.root, relativePath);
        if (full === path) continue;
        const open = openDocs().find((doc) => doc.path === full);
        const openEditor = open && [...open.editors][0];
        let file;
        try { file = openEditor ? { editor: openEditor, doc: openEditor.view.state.doc } : await fs.read(app.target, full); } catch { continue; }
        const text = openEditor ? file.doc.toString() : file.content;
        if (!text.includes(target.name)) continue;
        const found = await usagesInText(text, full, target.name);
        if (!found.length) continue;
        files.set(full, file);
        rows.push(...found.map((usage) => ({ ...usage, path: full })));
    }
    return { rows, files };
};

const preview = (name, next, rows) => modal(`Rename ${name} to ${next}`, (close) => {
    const boxes = rows.map(() => el('input', { type: 'checkbox', checked: true }));
    return el('form.modal-body.rename-preview', { onsubmit: (event) => { event.preventDefault(); close(rows.filter((row, index) => boxes[index].checked)); } },
        el('p.muted', {}, `${rows.length} usage(s)`),
        el('ul', {}, rows.map((row, index) => el('li', {}, el('label', {}, boxes[index],
            el('span.muted', {}, `${relative(row.path)}:${row.line}`), el('code', {}, row.text.trim().slice(0, 160)))))),
        el('div.actions', {}, el('button.btn', { type: 'button', onclick: () => close(undefined) }, 'Cancel'), el('button.btn.pri', { type: 'submit', autofocus: true }, 'Do Refactor')));
}, { wide: true });

const apply = async (chosen, files, insert) => {
    const failed = [];
    for (const [path, file] of files) {
        const edits = chosen.filter((row) => row.path === path);
        if (!edits.length) continue;
        // Opened since the preview was built: edit the document, not the file behind it.
        const open = openDocs().find((doc) => doc.path === path);
        const editor = file.editor ?? (open && [...open.editors][0]);
        try {
            if (editor) {
                const { view } = editor;
                if (file.doc && view.state.doc !== file.doc) throw new Error('changed since the preview');
                const changes = edits.map((row) => {
                    const from = view.state.doc.line(row.line).from + row.col - 1;
                    return { from, to: from + row.length, insert };
                });
                const doc = openDocs().find((item) => item.editors.has(editor));
                const wasClean = doc && !doc.dirty;
                view.dispatch({ changes, userEvent: 'input.rename' });
                // Files that had no unsaved work are saved; the others stay modified.
                if (wasClean && !(await saveDoc(doc, true))) failed.push(`${relative(path)} (not saved)`);
            } else {
                // The hash of the previewed content guards against overwriting a newer file.
                await fs.write(app.target, path, replaceInText(file.content, edits, insert), file.hash);
            }
        } catch (error) {
            failed.push(`${relative(path)} (${error?.message ?? error})`);
        }
    }
    emit('files-changed');
    if (failed.length) toast(`Rename incomplete: ${failed.join(', ')}`, 'error', 10000);
};

/** Renames the identifier at the cursor of the active editor. */
export const renameSymbol = async () => {
    const tab = activeTab();
    const editor = tab?.editor;
    if (!editor || !tab.path || editor.view.state.readOnly) return;
    const { view } = editor;
    const target = renameTarget(view.state, view.state.selection.main.head, editor.language.id);
    if (!target?.ranges.length) { toast('Nothing to rename here'); return; }
    let next = (await askText('Rename', { value: target.name, label: `New name for ${target.name}` }))?.trim();
    if (next && target.name.startsWith('$') && !next.startsWith('$')) next = `$${next}`;
    if (!next || next === target.name) { view.focus(); return; }
    if (!(target.name.startsWith('$') ? /^\$[A-Za-z_\u0080-￿][\w\u0080-￿]*$/ : /^[A-Za-z_$\u0080-￿][\w$\u0080-￿]*$/).test(next)) { toast(`${next} is not a valid name`, 'error'); return; }
    const found = await busy('Finding usages', () => collect(editor, tab.path, target));
    if (!found) return;
    const chosen = await preview(target.name, next, found.rows);
    if (chosen?.length) await busy('Renaming', () => apply(chosen, found.files, next));
    view.focus();
};
