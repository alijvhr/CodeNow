/* Contract: one CodeMirror 6 editor per open file: language, completion, theme, font, JetBrains keys and conflict actions. */
import { Compartment, EditorState, RangeSetBuilder } from '@codemirror/state';
import {
    EditorView, Decoration, ViewPlugin, WidgetType, crosshairCursor, drawSelection, dropCursor, highlightActiveLine,
    highlightActiveLineGutter, highlightSpecialChars, highlightWhitespace, keymap, lineNumbers, rectangularSelection,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
    HighlightStyle, bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting, defaultHighlightStyle,
} from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';
import { completeAnyWord, keywordSource, languageFor, loadLanguage } from './languages.js';
import { growHistory, jetbrainsKeymap } from './keymap.js';
import { choose, parseConflicts } from './merge-resolve.js';
import { isDark, settings } from './settings.js';

const darcula = HighlightStyle.define([
    { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: '#cc7832' },
    { tag: [t.string, t.special(t.string), t.regexp], color: '#6a8759' },
    { tag: [t.number, t.bool, t.null, t.atom], color: '#6897bb' },
    { tag: [t.comment, t.lineComment, t.blockComment], color: '#808080', fontStyle: 'italic' },
    { tag: t.docComment, color: '#629755', fontStyle: 'italic' },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#ffc66d' },
    { tag: [t.propertyName, t.attributeName], color: '#9876aa' },
    { tag: [t.typeName, t.className, t.namespace], color: '#a9b7c6' },
    { tag: [t.tagName, t.angleBracket], color: '#e8bf6a' },
    { tag: t.meta, color: '#bbb529' },
    { tag: [t.heading], color: '#cc7832', fontWeight: 'bold' },
    { tag: t.link, color: '#287bde', textDecoration: 'underline' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.strong, fontWeight: 'bold' },
    { tag: t.invalid, color: '#bc3f3c' },
    { tag: [t.variableName, t.self], color: '#a9b7c6' },
]);
const intellij = HighlightStyle.define([
    { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.bool, t.null], color: '#0033b3' },
    { tag: [t.string, t.special(t.string)], color: '#067d17' },
    { tag: t.regexp, color: '#264eff' },
    { tag: [t.number], color: '#1750eb' },
    { tag: [t.comment, t.lineComment, t.blockComment], color: '#8c8c8c', fontStyle: 'italic' },
    { tag: t.docComment, color: '#8c8c8c', fontStyle: 'italic' },
    { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#00627a' },
    { tag: [t.propertyName, t.attributeName], color: '#871094' },
    { tag: [t.tagName, t.angleBracket], color: '#0033b3' },
    { tag: t.meta, color: '#9e880d' },
    { tag: t.heading, color: '#0033b3', fontWeight: 'bold' },
    { tag: t.link, color: '#006dcc', textDecoration: 'underline' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.strong, fontWeight: 'bold' },
    { tag: t.invalid, color: '#f50000' },
]);

const chrome = (dark) => EditorView.theme({
    '&': { height: '100%', backgroundColor: 'var(--editor-bg)', color: 'var(--editor-fg)' },
    '.cm-content': { caretColor: 'var(--accent)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
    '.cm-gutters': { backgroundColor: 'var(--editor-gutter)', color: 'var(--muted)', border: 'none' },
    '.cm-activeLine': { backgroundColor: 'var(--editor-active-line)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--editor-active-line)', color: 'var(--fg)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--editor-selection) !important' },
    '.cm-selectionMatch': { backgroundColor: 'var(--editor-match)' },
    '.cm-tooltip': { backgroundColor: 'var(--panel)', color: 'var(--fg)', border: '1px solid var(--border)' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' },
    '.cm-panels': { backgroundColor: 'var(--panel)', color: 'var(--fg)' },
}, { dark });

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

const compartments = ['language', 'theme', 'wrap', 'indent', 'numbers', 'whitespace', 'keys', 'readOnly'];

const configured = (part, value, language) => {
    const s = settings();
    switch (part) {
        case 'theme': return [chrome(isDark()), syntaxHighlighting(isDark() ? darcula : intellij), syntaxHighlighting(defaultHighlightStyle, { fallback: true })];
        case 'wrap': return s.wordWrap ? EditorView.lineWrapping : [];
        case 'indent': return [EditorState.tabSize.of(s.tabSize), indentUnit.of(s.indentWithTabs ? '\t' : ' '.repeat(s.tabSize))];
        case 'numbers': return s.lineNumbers ? [lineNumbers(), highlightActiveLineGutter(), foldGutter()] : [foldGutter()];
        case 'whitespace': return s.whitespace ? highlightWhitespace() : [];
        case 'keys': return keymap.of([...(s.keymap === 'jetbrains' ? jetbrainsKeymap : [indentWithTab]), ...closeBracketsKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...defaultKeymap]);
        case 'readOnly': return EditorState.readOnly.of(Boolean(value));
        case 'language': return language ?? [];
        default: return [];
    }
};

/** Creates an editor for `path` in `parent`. */
export const createEditor = ({ parent, doc, path, onChange, readOnly = false }) => {
    const slots = Object.fromEntries(compartments.map((name) => [name, new Compartment()]));
    const language = languageFor(path);
    const view = new EditorView({
        parent,
        state: EditorState.create({
            doc,
            extensions: [
                ...compartments.map((name) => slots[name].of(configured(name, readOnly))),
                highlightSpecialChars(), history(), drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true),
                indentOnInput(), bracketMatching(), closeBrackets(), rectangularSelection(), crosshairCursor(),
                highlightActiveLine(), highlightSelectionMatches(), search({ top: true }), growHistory, conflicts,
                autocompletion({ activateOnTyping: true, maxRenderedOptions: 80 }),
                EditorView.perLineTextDirection.of(true),
                EditorView.contentAttributes.of({ 'aria-label': `Editor: ${path}`, spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }),
                EditorView.updateListener.of((update) => { if (update.docChanged || update.selectionSet) onChange?.(update); }),
            ],
        }),
    });
    view.dom.dataset.path = path;
    const setPart = (name, value) => view.dispatch({ effects: slots[name].reconfigure(configured(name, value)) });
    loadLanguage(language).then((support) => {
        const completions = EditorState.languageData.of(() => [{ autocomplete: keywordSource(language) }, { autocomplete: completeAnyWord }]);
        view.dispatch({ effects: slots.language.reconfigure([support, completions]) });
    }).catch(() => {});
    const refresh = () => ['theme', 'wrap', 'indent', 'numbers', 'whitespace', 'keys'].forEach((name) => setPart(name));
    document.addEventListener('settingschange', refresh);
    return {
        view, language,
        setReadOnly: (value) => setPart('readOnly', value),
        destroy: () => { document.removeEventListener('settingschange', refresh); view.destroy(); },
    };
};
