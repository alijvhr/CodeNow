/* Contract: the project's file list (git, find, or a walk as fallback) and text search across it. */
import { fs, run, join } from './backend.js';
import { app } from './state.js';
import { on } from './ui.js';

const skip = new Set(['.git', 'node_modules', 'vendor', 'target', 'dist', 'build', '.idea', '.gradle', '__pycache__']);
let cached = null;

const walk = async (dir, out, limit) => {
    if (out.length >= limit) return;
    let entries;
    try { entries = await fs.list(app.target, dir); } catch { return; }
    for (const entry of entries) {
        if (out.length >= limit) return;
        if (entry.type === 'directory') { if (!skip.has(entry.name)) await walk(join(dir, entry.name), out, limit); }
        else out.push(join(dir, entry.name).slice(app.root.length + 1));
    }
};

/** Project-relative paths of the project's files (git-tracked and untracked, ignoring .gitignore'd). */
export const projectFiles = async () => {
    if (cached) return cached;
    const git = await run(app.target, app.root, ['git', 'ls-files', '-co', '--exclude-standard', '-z']).catch(() => null);
    if (git?.code === 0) return (cached = git.stdout.split('\0').filter(Boolean));
    if (app.project?.kind === 'ssh' || navigator.platform !== 'Win32') {
        const found = await run(app.target, app.root, ['find', '.', '-type', 'f', '-not', '-path', '*/.git/*', '-not', '-path', '*/node_modules/*']).catch(() => null);
        if (found?.code === 0) return (cached = found.stdout.split('\n').filter(Boolean).map((line) => line.replace(/^\.\//, '')));
    }
    const out = [];
    await walk(app.root, out, 20000);
    return (cached = out);
};
on('files-changed', () => { cached = null; });
on('project', () => { cached = null; });

export const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const searchPattern = ({ query, regex, word, matchCase }) => {
    const source = regex ? query : escapeRegex(query);
    return new RegExp(word ? `\\b(?:${source})\\b` : source, matchCase ? 'g' : 'gi');
};

const globToRegex = (mask) => new RegExp(`(^|/)${mask.split(',').map((part) => escapeRegex(part.trim()).replace(/\\\*/g, '[^/]*').replace(/\\\?/g, '.')).join('|')}$`);

/** Finds matches: [{ path, line, col, text }] (path relative to `dir`, capped at `limit`). */
export const searchText = async (options, dir = app.root, limit = 2000) => {
    const { query, regex, word, matchCase, mask } = options;
    if (!query) return [];
    const args = ['git', 'grep', '-z', '-n', '--column', '-I', '--untracked', '--no-color', matchCase ? null : '-i', word ? '-w' : null, regex ? '-E' : '-F', '-e', query, '--', ...(mask ? mask.split(',').map((part) => part.trim()) : [])].filter(Boolean);
    const git = await run(app.target, dir, args).catch(() => null);
    if (git && (git.code === 0 || (git.code === 1 && !git.stderr))) {
        return git.stdout.split('\n').filter(Boolean).slice(0, limit).map((line) => {
            const [path, number, col, ...text] = line.split('\0');
            return { path, line: Number(number), col: Number(col), text: text.join('\0') };
        });
    }
    // No git here: scan the files directly.
    const pattern = searchPattern(options);
    const filter = mask ? globToRegex(mask) : null;
    const prefix = dir === app.root ? '' : `${dir.slice(app.root.length + 1)}/`;
    const results = [];
    for (const path of await projectFiles()) {
        if (!path.startsWith(prefix) || (filter && !filter.test(path))) continue;
        let content;
        try { ({ content } = await fs.read(app.target, join(app.root, path))); } catch { continue; }
        content.split('\n').forEach((text, index) => {
            pattern.lastIndex = 0;
            const match = pattern.exec(text);
            if (match && results.length < limit) results.push({ path: path.slice(prefix.length), line: index + 1, col: match.index + 1, text });
        });
        if (results.length >= limit) break;
    }
    return results;
};

/** Fuzzy score of `query` against `text` (higher is better), or -1 when not all characters match in order. */
export const fuzzy = (query, text) => {
    if (!query) return 0;
    const q = query.toLowerCase();
    const t = text.toLowerCase();
    const name = t.slice(t.lastIndexOf('/') + 1);
    if (name.startsWith(q)) return 1000 - name.length;
    if (name.includes(q)) return 800 - name.length;
    if (t.includes(q)) return 600 - t.length;
    let score = 0;
    let at = 0;
    let streak = 0;
    for (const char of q) {
        const found = t.indexOf(char, at);
        if (found < 0) return -1;
        streak = found === at ? streak + 1 : 0;
        score += 10 + streak * 5 - Math.min(found - at, 10) + (found === 0 || '/_-. '.includes(t[found - 1]) || text[found] !== t[found] ? 15 : 0);
        at = found + 1;
    }
    return score - t.length / 10;
};
