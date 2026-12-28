/* Contract: in-memory stand-in for the native backend, so the UI runs and is testable in a plain browser. */
const files = new Map(Object.entries({
    '/demo/README.md': '# Demo\n\nA sample project for **CodeNow**.\n',
    '/demo/src/main.js': "import { greet } from './util.js';\n\nconst name = 'world';\nconsole.log(greet(name));\n",
    '/demo/src/util.js': 'export function greet(name) {\n    return `Hello, ${name}!`;\n}\n',
    '/demo/src/user-service.js': '/**\n * Keeps the known users.\n * @param {Map<string, number>} $seed starting ids\n * @returns {UserService}\n */\nexport class UserService {\n    findUser(id, fallback = null) {\n        return fallback ?? id;\n    }\n}\n',
    '/demo/lang/en/messages.php': "<?php\n\nreturn [\n    'welcome' => 'Welcome, friend',\n];\n",
    '/demo/lang/fa/messages.php': "<?php\n\nreturn [\n    'welcome' => 'خوش آمدید',\n];\n",
    '/demo/src/page.php': "<?php\n\nclass Page\n{\n    public function title($user)\n    {\n        return __('messages.welcome') . $user;\n    }\n}\n",
    '/demo/app.py': 'def main():\n    print("hi")\n\nif __name__ == "__main__":\n    main()\n',
    '/demo/style.css': 'body {\n    margin: 0;\n}\n',
    '/demo/deploy.sh': '#!/bin/sh\nrelease() {\n    echo "release ((v1)"\n    for f in $(ls dist); do\n        cp "$f" /srv\n    done\n}\n\nif [ -n "$1" ]; then\n    release\nfi\n',
}));
const encoder = new TextEncoder();
const hash = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
const dirs = () => {
    const set = new Set(['/', '/demo']);
    for (const path of files.keys()) {
        let dir = path;
        while ((dir = dir.replace(/\/[^/]+$/, '')) && dir !== '') set.add(dir);
    }
    return set;
};

const bridged = async (command, args) => {
    const response = await fetch('/__bridge', { method: 'POST', body: JSON.stringify({ command, args }) });
    const { ok, result, error } = await response.json();
    if (!ok) throw error;
    return command === 'fs_bytes' ? new Uint8Array(result).buffer : result;
};

const terminals = new Map();

export const mockInvoke = async (command, args) => {
    if (import.meta.env.CODENOW_BRIDGE && (command.startsWith('fs_') || command === 'run_command')) return bridged(command, args);
    const { path } = args;
    switch (command) {
        case 'fs_home': return '/demo';
        case 'fs_list': {
            const prefix = path.replace(/\/$/, '') + '/';
            const entries = new Map();
            for (const item of [...files.keys(), ...dirs()]) {
                if (!item.startsWith(prefix) || item === prefix) continue;
                const [name, ...rest] = item.slice(prefix.length).split('/');
                if (name) entries.set(name, rest.length || dirs().has(prefix + name) ? 'directory' : 'file');
            }
            return [...entries].map(([name, type]) => ({ name, type }))
                .sort((a, b) => (a.type !== 'directory') - (b.type !== 'directory') || a.name.localeCompare(b.name));
        }
        case 'fs_read':
            if (!files.has(path)) throw 'No such file';
            return { content: files.get(path), hash: await hash(files.get(path)) };
        case 'fs_bytes': return encoder.encode(files.get(path) ?? '').buffer;
        case 'fs_write':
            if (args.expected && files.has(path) && await hash(files.get(path)) !== args.expected) throw 'The file changed on disk since it was opened.';
            files.set(path, args.content);
            return hash(args.content);
        case 'fs_create':
            if (args.directory) files.set(`${path}/.keep`, '');
            else if (files.has(path)) throw 'A file with that name exists.';
            else files.set(path, '');
            return null;
        case 'fs_rename':
            for (const [key, value] of [...files]) {
                if (key === args.from || key.startsWith(`${args.from}/`)) {
                    files.delete(key);
                    files.set(args.to + key.slice(args.from.length), value);
                }
            }
            return null;
        case 'fs_delete':
            for (const key of [...files.keys()]) if (key === path || key.startsWith(`${path}/`)) files.delete(key);
            return null;
        case 'run_command': {
            const [program, ...rest] = args.args;
            if (program === 'git') return { code: 128, stdout: '', stderr: 'git is not available in the browser preview' };
            if (program === 'find' || (program === 'git' && rest[0] === 'ls-files')) {
                return { code: 0, stdout: [...files.keys()].filter((key) => key.startsWith(args.cwd)).map((key) => `.${key.slice(args.cwd.length)}`).join('\n'), stderr: '' };
            }
            if (program === 'grep') {
                const needle = rest.at(-2);
                const lines = [];
                for (const [key, value] of files) {
                    value.split('\n').forEach((line, index) => {
                        if (line.toLowerCase().includes(needle.toLowerCase())) lines.push(`.${key.slice(args.cwd.length)}:${index + 1}:${line}`);
                    });
                }
                return { code: lines.length ? 0 : 1, stdout: lines.join('\n'), stderr: '' };
            }
            return { code: 127, stdout: '', stderr: `${program}: not available in the browser preview` };
        }
        case 'ssh_fingerprint': return 'SHA256:mockmockmockmockmockmockmockmockmockmockmoc'; // the OpenSSH format the sync server accepts
        // No shell in a browser: input is echoed, control characters in caret notation.
        case 'term_start':
            terminals.set(args.id, args.onEvent);
            setTimeout(() => args.onEvent({ kind: 'output', data: btoa('Terminals need the CodeNow app.\r\n') }), 0);
            return null;
        case 'term_input':
            if (args.input.kind === 'text') terminals.get(args.id)?.({ kind: 'output', data: btoa(String.fromCharCode(...new TextEncoder().encode(
                args.input.data.replace(/\r/g, '\r\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, (char) => `^${String.fromCharCode(char.charCodeAt(0) + 64)}`)))) });
            return null;
        case 'term_close':
            terminals.delete(args.id);
            return null;
        default: return null;
    }
};
