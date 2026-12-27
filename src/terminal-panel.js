/* Contract: terminal tabs in the bottom panel: the shared terminal component over a local PTY (desktop) or an SSH PTY channel, started in the project folder. */
import { createTerminalTabs } from '@alijvhr/ide-terminal';
import '@alijvhr/ide-terminal/style.css';
import { terminal as backend } from './backend.js';
import { app, relative } from './state.js';
import { on, toast } from './ui.js';
import { settings } from './settings.js';

let tabs;
let count = 0;

const decode = (data) => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
const fontFamily = () => settings().fontFamily || 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace';

const session = (target, cwd) => ({ emit }) => {
    const id = `term-${Date.now()}-${++count}`;
    return {
        start: (cols, rows) => backend.start(target, cwd, id, cols, rows, (event) => emit(event.kind === 'output' ? { kind: 'output', data: decode(event.data) } : event)),
        // The backend takes text only; xterm's binary input (legacy mouse reports) is not forwarded.
        input: (data) => backend.input(id, data).catch(() => {}),
        resize: (cols, rows) => backend.resize(id, cols, rows).catch(() => {}),
        close: () => backend.close(id).catch(() => {}),
    };
};

/** Opens a terminal in `cwd` (default: project root). */
export const openTerminal = (cwd = app.root) => {
    if (!app.target) return;
    tabs.open({ title: cwd === app.root ? `${app.project.name}` : relative(cwd), session: session(app.target, cwd) });
};

export const fitTerminals = () => requestAnimationFrame(() => tabs?.fit());
export const hasTerminals = () => Boolean(tabs?.tabs.length);
export const terminalFocused = () => Boolean(tabs?.focused());
/** Call after the panel element moved into another window. */
export const terminalsMoved = () => tabs?.moved();

export const mountTerminals = (container) => {
    tabs = createTerminalTabs(container, {
        menu: [{ label: 'New terminal', run: () => openTerminal() }],
        notify: toast,
        storage: { font: 'codenow-terminal-font-size', snippets: 'codenow-terminal-snippets' },
        fontSize: settings().fontSize - 1,
        fontFamily: fontFamily(),
        keyRow: settings().extraKeys,
        terminalOptions: { scrollback: 5000 },
    });
    let size = settings().fontSize;
    document.addEventListener('settingschange', () => {
        tabs.refreshTheme();
        tabs.setFontFamily(fontFamily());
        tabs.setKeyRow(settings().extraKeys);
        // The editor zoom shortcuts change the terminal too; other settings keep its own size.
        if (size !== settings().fontSize) tabs.setFontSize((size = settings().fontSize) - 1);
    });
    on('project', () => tabs.closeAll());
};
