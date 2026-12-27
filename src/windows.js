/* Contract: detached windows: same-origin about:blank popups (one JS realm) that borrow live DOM from the main window, mirror its styles and theme, re-root editors and report when they close. */
import { EditorView } from '@codemirror/view';
import { setActiveDocument } from './state.js';
import { toast } from './ui.js';
import { native } from './backend.js';

const windows = new Set();
const hooks = [];
let count = 0;

const track = (win) => {
    const focused = () => setActiveDocument(win.document);
    win.addEventListener('focus', focused);
    win.document.addEventListener('pointerdown', focused, true);
    win.document.addEventListener('keydown', focused, true);
};

/** Runs `hook(document)` for the main window and for every window opened later. */
export const eachDocument = (hook) => {
    if (!hooks.length) track(window);
    hooks.push(hook);
    hook(document);
    for (const win of windows) hook(win.document);
};

/** Points the CodeMirror views inside `node` at the document it is in now. */
export const adopt = (node) => {
    for (const dom of node.querySelectorAll('.cm-editor')) EditorView.findFromDOM(dom)?.setRoot(dom.ownerDocument);
};

// The phone layout follows the main window only: a narrow detached window keeps the desktop rules.
const dropPhoneRules = (style) => {
    const rules = style.sheet?.cssRules;
    for (let index = (rules?.length ?? 0) - 1; index >= 0; index--) {
        if (rules[index].media?.mediaText.includes('max-width: 768px')) style.sheet.deleteRule(index);
    }
};

// Copies the app's stylesheets and <html> attributes (theme, font size) and keeps them current.
const mirror = (doc) => {
    const copies = new Map();
    const styles = () => {
        const sources = [...document.head.querySelectorAll('style, link[rel="stylesheet"]')];
        for (const [source, copy] of copies) if (!sources.includes(source)) { copy.remove(); copies.delete(source); }
        for (const source of sources) {
            let copy = copies.get(source);
            if (!copy) {
                const added = copy = source.cloneNode(true);
                if (source.href) added.href = source.href;
                added.onload = () => dropPhoneRules(added);
                copies.set(source, added);
                doc.head.append(added);
            } else if (source.tagName === 'STYLE' && copy.dataset.source !== source.textContent) copy.textContent = source.textContent;
            else continue;
            if (source.tagName === 'STYLE') copy.dataset.source = source.textContent;
            dropPhoneRules(copy);
        }
    };
    const root = () => {
        for (const { name, value } of document.documentElement.attributes) doc.documentElement.setAttribute(name, value);
        doc.documentElement.dataset.window = '';
    };
    const head = new MutationObserver(styles);
    const html = new MutationObserver(root);
    head.observe(document.head, { childList: true, subtree: true, characterData: true });
    html.observe(document.documentElement, { attributes: true });
    styles();
    root();
    return () => { head.disconnect(); html.disconnect(); };
};

// Desktop app: popups are Tauri windows that window.close() leaves open and empty, so destroy them by label and title.
const destroyNative = async (title) => {
    const { getAllWindows } = await import('@tauri-apps/api/window');
    for (const other of await getAllWindows()) {
        if (other.label.startsWith('main-created-') && (title === undefined || await other.title() === title)) await other.destroy();
    }
};
// Closing the app's window closes the detached ones, so the app can exit.
if (native) import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested(() => destroyNative().catch(() => {})));

/**
 * Opens a window; `onClose` runs once, while its nodes can still be taken back.
 * Returns { win, doc, close } or null when the window was refused.
 */
export const openWindow = (title, onClose, { width = 960, height = 680 } = {}) => {
    const win = window.open('about:blank', `codenow-${Date.now()}-${++count}`, `popup,width=${width},height=${height}`);
    if (!win) { toast('Could not open a new window.', 'error'); return null; }
    const doc = win.document;
    // Unique, as the native window is found by its title.
    const name = `${title} – CodeNow${count > 1 ? ` (${count})` : ''}`;
    doc.title = name;
    const unmirror = mirror(doc);
    let open = true;
    let timer;
    const finish = () => {
        if (!open) return;
        open = false;
        clearInterval(timer);
        unmirror();
        windows.delete(win);
        // A dialog left in this window resolves as cancelled.
        doc.querySelectorAll('dialog[open]').forEach((dialog) => dialog.dispatchEvent(new Event('cancel', { cancelable: true })));
        setActiveDocument(document);
        onClose();
    };
    win.addEventListener('pagehide', finish);
    // Not every webview fires pagehide when the user closes the window.
    timer = setInterval(() => { if (win.closed || !win.document?.defaultView) finish(); }, 400);
    windows.add(win);
    track(win);
    hooks.forEach((hook) => hook(doc));
    const close = () => {
        finish();
        win.close();
        if (native) destroyNative(name).catch(() => {});
    };
    return { win, doc, close };
};

globalThis.addEventListener?.('pagehide', () => windows.forEach((win) => win.close()));
