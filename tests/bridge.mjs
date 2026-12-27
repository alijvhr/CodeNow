// Test-only Vite plugin: serves the native backend's file and command calls from Node, so browser tests drive real git.
// Enabled only when CODENOW_BRIDGE=1 (see vite.config.js); never part of a build.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const hash = (data) => createHash('sha256').update(data).digest('hex');
const handlers = {
    fs_home: () => homedir(),
    fs_list: async ({ path: dir }) => (await fs.readdir(dir, { withFileTypes: true }))
        .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file' }))
        .sort((a, b) => (a.type !== 'directory') - (b.type !== 'directory') || a.name.localeCompare(b.name)),
    fs_read: async ({ path: file }) => { const data = await fs.readFile(file); return { content: data.toString('utf8'), hash: hash(data) }; },
    fs_bytes: async ({ path: file }) => [...await fs.readFile(file)],
    fs_write: async ({ path: file, content, expected }) => {
        if (expected && hash(await fs.readFile(file)) !== expected) throw new Error('The file changed on disk since it was opened.');
        await fs.writeFile(file, content);
        return hash(Buffer.from(content));
    },
    fs_create: async ({ path: target, directory }) => (directory ? fs.mkdir(target, { recursive: true }) : fs.writeFile(target, '', { flag: 'wx' })).then(() => null),
    fs_rename: async ({ from, to }) => fs.rename(from, to).then(() => null),
    fs_delete: async ({ path: target }) => fs.rm(target, { recursive: true, force: true }).then(() => null),
    run_command: ({ cwd, args, input }) => new Promise((resolve) => {
        const child = execFile(args[0], args.slice(1), { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 16 << 20 }, (error, stdout, stderr) =>
            resolve({ code: error ? (typeof error.code === 'number' ? error.code : 127) : 0, stdout, stderr }));
        // git may exit before its stdin is written; without a listener that EPIPE kills the test server.
        child.stdin.on('error', () => {});
        child.stdin.end(input ?? '');
    }),
};

export const bridge = () => ({
    name: 'codenow-test-bridge',
    configureServer(server) {
        server.middlewares.use('/__bridge', async (request, response) => {
            let body = '';
            for await (const chunk of request) body += chunk;
            const { command, args } = JSON.parse(body);
            try {
                const result = await handlers[command]?.(args);
                response.end(JSON.stringify({ ok: true, result: result ?? null }));
            } catch (error) {
                response.end(JSON.stringify({ ok: false, error: String(error.message ?? error) }));
            }
        });
    },
});
