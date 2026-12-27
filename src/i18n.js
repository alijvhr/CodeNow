/* Contract: translation keys in the project: go to their definition in the language files and show the value on hover. */
import { lookupKey, translationFiles, translationHover, translationKeyAt } from '@alijvhr/ide-editor';
import { fs, join } from './backend.js';
import { projectFiles } from './project-files.js';
import { app } from './state.js';
import { on, showMenu, toast } from './ui.js';
import { openFile } from './workbench.js';

const contents = new Map();
for (const event of ['files-changed', 'saved', 'project']) on(event, () => contents.clear());

const read = (path) => {
    if (!contents.has(path)) contents.set(path, fs.read(app.target, path).then((file) => file.content, () => ''));
    return contents.get(path);
};

/** [{ locale, value, path, line, col }], English first. */
const definitions = async (kind, key) => {
    if (!app.root) return [];
    const found = await Promise.all(translationFiles(kind, key, await projectFiles().catch(() => [])).slice(0, 200).map(async (file) => {
        const path = join(app.root, file.path);
        const hit = lookupKey(await read(path), file.path, file.key);
        return hit && { ...hit, locale: file.locale, path, file: file.path };
    }));
    return found.filter(Boolean).sort((a, b) => b.locale.startsWith('en') - a.locale.startsWith('en') || a.locale.localeCompare(b.locale));
};

export const translationTooltip = translationHover(async (kind, key) => (await definitions(kind, key))[0] ?? null);

/** Handles go-to-definition at `pos` when it is inside a translation key; false otherwise. */
export const goToTranslation = ({ view, pos }) => {
    const line = view.state.doc.lineAt(Math.min(pos, view.state.doc.length));
    const found = translationKeyAt(line.text, pos - line.from);
    if (!found) return false;
    definitions(found.kind, found.key).then((hits) => {
        const open = (hit) => openFile(hit.path, { line: hit.line, col: hit.col });
        if (!hits.length) toast(`No translation found for ${found.key}`);
        else if (hits.length === 1) open(hits[0]);
        else {
            const at = view.coordsAtPos(Math.min(pos, view.state.doc.length));
            showMenu({ clientX: at?.left, clientY: at?.bottom }, hits.map((hit) => ({ label: `${hit.locale}: ${hit.value.slice(0, 80)}`, shortcut: `${hit.file}:${hit.line}`, run: () => open(hit) })));
        }
    });
    return true;
};
