/* Contract: CodeNow's editor: the shared package with its settings, the Git conflict actions and project-wide go to definition. */
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { createEditor as createShared } from '@alijvhr/ide-editor';
import '@alijvhr/ide-editor/style.css';
import { join } from './backend.js';
import { projectBookmarks } from './bookmarks.js';
import { goToTranslation, translationTooltip } from './i18n.js';
import { choose, parseConflicts } from './merge-resolve.js';
import { projectSymbols } from './project-symbols.js';
import { isDark, settings } from './settings.js';
import { app, relative } from './state.js';
import { showMenu, toast } from './ui.js';
import { openFile } from './workbench.js';

class ConflictActions extends WidgetType {
    constructor(index) { super(); this.index = index; }
    eq(other) { return other.index === this.index; }
    toDOM(view) {
        const bar = document.createElement('div');
        bar.className = 'cm-conflict-actions';
        for (const [side, label] of [['ours', 'Accept Yours'], ['theirs', 'Accept Theirs'], ['both', 'Accept Both']]) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.onmousedown = (event) => {
                event.preventDefault();
                const text = choose(view.state.doc.toString(), this.index, side);
                view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, userEvent: 'input.resolve' });
            };
            bar.append(button);
        }
        return bar;
    }
    ignoreEvent() { return true; }
}

const conflictDecorations = (view) => {
    const builder = new RangeSetBuilder();
    const { doc } = view.state;
    if (!doc.toString().includes('<<<<<<<')) return builder.finish();
    let line = 1;
    let index = 0;
    for (const part of parseConflicts(doc.toString())) {
        if (part.type === 'text') { line += part.lines.length; continue; }
        const rows = [['cm-conflict-marker', 1], ['cm-conflict-ours', part.ours.length]];
        if (part.base) rows.push(['cm-conflict-marker', 1], ['cm-conflict-base', part.base.length]);
        rows.push(['cm-conflict-marker', 1], ['cm-conflict-theirs', part.theirs.length], ['cm-conflict-marker', 1]);
        const first = doc.line(line);
        builder.add(first.from, first.from, Decoration.widget({ widget: new ConflictActions(index++), side: -1, block: true }));
        for (const [className, count] of rows) {
            for (let i = 0; i < count; i++, line++) {
                const row = doc.line(line);
                builder.add(row.from, row.from, Decoration.line({ class: className }));
            }
        }
    }
    return builder.finish();
};

const conflicts = ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = conflictDecorations(view); }
    update(update) { if (update.docChanged) this.decorations = conflictDecorations(update.view); }
}, { decorations: (plugin) => plugin.decorations });

const goToSymbol = async (path, name, { view, pos, local }) => {
    let hits = local.map((symbol) => ({ ...symbol, path }));
    if (!hits.length) {
        const found = await projectSymbols().catch(() => []);
        hits = found.filter((symbol) => symbol.name === name).map((symbol) => ({ ...symbol, path: join(app.root, symbol.path) }));
    }
    const open = (hit) => openFile(hit.path, { line: hit.line, col: hit.col });
    if (!hits.length) toast(`No definition found for ${name}`);
    else if (hits.length === 1) open(hits[0]);
    else {
        const at = view.coordsAtPos(Math.min(pos, view.state.doc.length));
        showMenu({ clientX: at?.left, clientY: at?.bottom }, hits.slice(0, 30).map((hit) => ({ label: hit.signature, shortcut: `${relative(hit.path)}:${hit.line}`, run: () => open(hit) })));
    }
};

/** Creates an editor for `path` in `parent`. */
export const createEditor = ({ parent, doc, path, onChange, readOnly = false }) => {
    const editor = createShared({
        parent, doc, path, onChange, readOnly,
        config: () => ({ ...settings(), dark: isDark() }),
        extensions: [conflicts, translationTooltip, projectBookmarks(path)],
        // The open file's own symbols are parsed live by the editor.
        symbols: async () => (app.root ? (await projectSymbols()).filter((symbol) => join(app.root, symbol.path) !== path) : []),
        onDefinition: (name, context) => goToTranslation(context) || goToSymbol(path, name, context),
    });
    document.addEventListener('settingschange', editor.reconfigure);
    const { destroy } = editor;
    editor.destroy = () => { document.removeEventListener('settingschange', editor.reconfigure); destroy(); };
    return editor;
};
