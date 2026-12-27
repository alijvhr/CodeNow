/* Contract: the project's symbol index: one `git grep` for definition lines (else a scan of the files), cached until files change. */
import { definitionPattern, languageFor, parseSymbols } from '@alijvhr/ide-editor';
import { fs, run, join } from './backend.js';
import { app } from './state.js';
import { on } from './ui.js';
import { projectFiles } from './project-files.js';

let cached = null;

const grep = async () => {
    const git = await run(app.target, app.root, ['git', 'grep', '-z', '-n', '--column', '-I', '--untracked', '--no-color', '-E', '-e', definitionPattern]).catch(() => null);
    if (!git || !(git.code === 0 || (git.code === 1 && !git.stderr))) return null;
    const out = [];
    for (const row of git.stdout.split('\n')) {
        const [path, number, , ...text] = row.split('\0');
        if (!text.length) continue;
        // shortcut: a parameter list wrapped over several lines stays cut in the signature; read the file if hints need it.
        for (const symbol of parseSymbols(text.join('\0'), languageFor(path).id)) out.push({ ...symbol, path, line: Number(number) });
    }
    return out;
};

const scan = async () => {
    const paths = (await projectFiles()).filter((path) => !['text', 'json', 'markdown'].includes(languageFor(path).id)).slice(0, 5000);
    const out = [];
    for (let at = 0; at < paths.length; at += 8) {
        await Promise.all(paths.slice(at, at + 8).map(async (path) => {
            try {
                const { content } = await fs.read(app.target, join(app.root, path));
                for (const symbol of parseSymbols(content, languageFor(path).id)) out.push({ ...symbol, path });
            } catch { /* unreadable or binary */ }
        }));
    }
    return out;
};

/** [{ name, kind, line, col, signature, path }] (path relative to the project root). */
export const projectSymbols = () => {
    if (!cached) {
        cached = grep().then((found) => found ?? scan());
        cached.catch(() => { cached = null; });
    }
    return cached;
};
for (const event of ['files-changed', 'saved', 'project']) on(event, () => { cached = null; });
