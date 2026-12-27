/* Contract: the content of a diff tab: side-by-side or unified view, next/previous difference, collapsing unchanged text and an optionally editable right side. The tab and its document belong to workbench.openDiff. */
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { MergeView, unifiedMergeView, getChunks, goToNextChunk, goToPreviousChunk } from '@codemirror/merge';
import { el, iconButton } from './ui.js';
import { isMobile } from './state.js';

const key = 'codenow-diff';

/** Appends the toolbar and the diff to `parent`. `onUpdate` makes the right side editable. */
export const createDiff = ({ parent, left, right, leftLabel, rightLabel, support, onUpdate, onOpen }) => {
    const prefs = { unified: isMobile(), collapse: true, ...JSON.parse(localStorage.getItem(key) ?? '{}') };
    const shared = [support, EditorView.perLineTextDirection.of(true)];
    const readOnly = [...shared, EditorView.editable.of(false), EditorState.readOnly.of(true)];
    const own = onUpdate ? [...shared, history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.updateListener.of(onUpdate)] : readOnly;
    let merge = null;
    let view = null;

    const count = el('span.muted.diff-count', { 'aria-live': 'polite' });
    const chunks = () => getChunks(view.state)?.chunks ?? [];
    const describe = (at) => {
        const total = chunks().length;
        const text = total === 1 ? '1 difference' : `${total} differences`;
        count.textContent = at ? `${at} of ${text}` : text;
    };
    const go = (step) => {
        (step > 0 ? goToNextChunk : goToPreviousChunk)(view);
        const head = view.state.selection.main.head;
        describe(chunks().filter((chunk) => Math.min(chunk.fromB, view.state.doc.length) <= head).length);
        view.focus();
    };

    const build = (text) => {
        const collapseUnchanged = prefs.collapse ? { margin: 3, minSize: 6 } : undefined;
        if (prefs.unified) {
            view = new EditorView({ parent: body, doc: text, extensions: [...own, unifiedMergeView({ original: left, mergeControls: false, collapseUnchanged })] });
            merge = view;
        } else {
            merge = new MergeView({ parent: body, a: { doc: left, extensions: readOnly }, b: { doc: text, extensions: own }, collapseUnchanged });
            view = merge.b;
        }
        const first = chunks()[0];
        if (first) view.dispatch({ selection: { anchor: Math.min(first.fromB, view.state.doc.length) }, scrollIntoView: true });
        describe();
    };
    const toggle = (name, label) => el('button.btn', { type: 'button', 'aria-pressed': String(prefs[name]), onclick: (event) => {
        prefs[name] = !prefs[name];
        event.currentTarget.setAttribute('aria-pressed', String(prefs[name]));
        localStorage.setItem(key, JSON.stringify(prefs));
        const text = view.state.doc.toString();
        merge.destroy();
        build(text);
        head.classList.toggle('unified', prefs.unified);
    } }, label);

    const head = el(`div.diff-head${prefs.unified ? '.unified' : ''}`, {}, el('span', {}, leftLabel), el('span', {}, rightLabel));
    parent.append(el('div.diff-toolbar', { role: 'toolbar', 'aria-label': 'Diff' },
        iconButton('arrow-up', 'Previous difference (Shift+F7)', () => go(-1)),
        iconButton('arrow-down', 'Next difference (F7)', () => go(1)),
        count, el('span.spacer'), toggle('unified', 'Unified'), toggle('collapse', 'Collapse unchanged'),
        onOpen ? el('button.btn', { type: 'button', onclick: onOpen }, 'Open file') : null), head);
    const body = parent.appendChild(el('div.diff-body'));
    build(right);

    return { get view() { return view; }, next: () => go(1), previous: () => go(-1), destroy: () => merge.destroy() };
};
