/* Contract: IDE settings persisted in localStorage; `settingschange` on document after each change. */
const key = 'codenow-settings';
export const defaults = {
    theme: 'system', fontFamily: '', fontSize: 14, lineHeight: 1.5, tabSize: 4, indentWithTabs: false,
    wordWrap: false, lineNumbers: true, whitespace: false, autosave: 'focus', keymap: 'jetbrains',
    viewMode: 'tabs', autoFetch: 5, updateMethod: 'merge', autoResolve: true, confirmClose: true, extraKeys: 'auto',
};
const clamp = (value, min, max, fallback) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback;

export const normalize = (value = {}) => {
    const next = { ...defaults, ...value };
    next.fontSize = Math.round(clamp(next.fontSize, 8, 40, defaults.fontSize));
    next.lineHeight = clamp(next.lineHeight, 1, 3, defaults.lineHeight);
    next.tabSize = Math.round(clamp(next.tabSize, 1, 8, defaults.tabSize));
    next.autoFetch = Math.round(clamp(next.autoFetch, 0, 120, defaults.autoFetch));
    // Plain font-family syntax only; the value lands in CSS.
    if (!/^[\w\s,'"-]{0,200}$/.test(next.fontFamily)) next.fontFamily = '';
    if (!['tabs', 'panes'].includes(next.viewMode)) next.viewMode = defaults.viewMode;
    if (!['system', 'dark', 'light'].includes(next.theme)) next.theme = defaults.theme;
    for (const flag of ['indentWithTabs', 'wordWrap', 'lineNumbers', 'whitespace', 'autoResolve', 'confirmClose']) next[flag] = Boolean(next[flag]);
    return next;
};

let current = normalize((() => {
    try { return JSON.parse(globalThis.localStorage?.getItem(key) ?? '{}'); } catch { return {}; }
})());

export const settings = () => current;
export const isDark = () => current.theme === 'dark' || (current.theme === 'system' && globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches !== false);

const apply = () => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.dataset.theme = isDark() ? 'dark' : 'light';
    root.style.setProperty('--editor-font-size', `${current.fontSize}px`);
    root.style.setProperty('--editor-line-height', String(current.lineHeight));
    if (current.fontFamily) root.style.setProperty('--editor-font', current.fontFamily);
    else root.style.removeProperty('--editor-font');
};

export const updateSettings = (patch, persist = true) => {
    current = normalize({ ...current, ...patch });
    if (persist) {
        try { localStorage.setItem(key, JSON.stringify(current)); } catch { /* applies for this session */ }
    }
    apply();
    document.dispatchEvent(new CustomEvent('settingschange', { detail: patch }));
};

if (typeof document !== 'undefined') {
    apply();
    globalThis.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
        apply();
        document.dispatchEvent(new CustomEvent('settingschange', { detail: { theme: current.theme } }));
    });
}
