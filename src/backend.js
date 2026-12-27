/* Contract: one call surface for project files, commands and terminals; Tauri in the app, an in-memory mock in a plain browser. */
import { mockInvoke } from './mock-backend.js';

const tauri = globalThis.__TAURI_INTERNALS__;
export const native = Boolean(tauri);
let api;
/** A raw backend command (plugins included); the browser preview answers unknown ones with null. */
export const call = async (command, args = {}) => {
    if (!native) return mockInvoke(command, args);
    api ??= await import('@tauri-apps/api/core');
    return api.invoke(command, args);
};

/** The backend target of a project: this machine or an SSH connection. */
export const targetOf = (project, connection) => project.kind === 'ssh' ?
    { kind: 'ssh', profile: { id: connection.id, host: connection.host, port: Number(connection.port) || 22, username: connection.username,
        fingerprint: connection.fingerprint, auth: connection.auth, secret: connection.secret ?? '', passphrase: connection.passphrase || null } } :
    { kind: 'local' };

export const fs = {
    home: (target) => call('fs_home', { target }),
    list: (target, path) => call('fs_list', { target, path }),
    read: (target, path) => call('fs_read', { target, path }),
    bytes: async (target, path) => new Uint8Array(await call('fs_bytes', { target, path })),
    write: (target, path, content, expected) => call('fs_write', { target, path, content, expected: expected ?? null }),
    create: (target, path, directory = false) => call('fs_create', { target, path, directory }),
    rename: (target, from, to) => call('fs_rename', { target, from, to }),
    remove: (target, path) => call('fs_delete', { target, path }),
};

/** Runs a program without a shell; resolves to { code, stdout, stderr }. */
export const run = (target, cwd, args, { input, seconds } = {}) =>
    call('run_command', { target, cwd, args, input: input ?? null, seconds: seconds ?? null });

export const ssh = {
    fingerprint: (host, port) => call('ssh_fingerprint', { host, port: Number(port) || 22 }),
    forget: (id) => call('ssh_forget', { id }),
};

export const terminal = {
    start: async (target, cwd, id, cols, rows, onEvent) => {
        if (!native) return mockInvoke('term_start', { id, onEvent });
        api ??= await import('@tauri-apps/api/core');
        const events = new api.Channel();
        events.onmessage = onEvent;
        return api.invoke('term_start', { target, cwd, id, cols, rows, events });
    },
    input: (id, data) => call('term_input', { id, input: { kind: 'text', data } }),
    resize: (id, cols, rows) => call('term_input', { id, input: { kind: 'resize', cols, rows } }),
    close: (id) => call('term_close', { id }),
};

export const openExternal = async (url) => {
    if (!native) return window.open(url, '_blank', 'noopener');
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    return openUrl(url);
};

export const join = (dir, name) => `${dir.replace(/[\\/]+$/, '')}/${name}`;
export const parentOf = (path) => path.replace(/[\\/][^\\/]+$/, '') || '/';
export const baseName = (path) => path.split(/[\\/]/).pop();
