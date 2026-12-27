/* Contract: Find / Replace in Files (Ctrl+Shift+F / Ctrl+Shift+R): options, file mask, results grouped by file, replace all. */
import { fs, join } from './backend.js';
import { app, relative } from './state.js';
import { el, emit, on, confirmAction, toast, busy } from './ui.js';
import { openFile, openDocs, saveDoc } from './workbench.js';
import { searchPattern, searchText } from './project-files.js';

let form;
let results;
let scope = '';

const toggle = (name, label, title) => el('button.chip', { type: 'button', 'aria-pressed': 'false', title, dataset: { option: name },
    onclick: (event) => { const node = event.currentTarget; node.setAttribute('aria-pressed', String(node.getAttribute('aria-pressed') !== 'true')); find(); } }, label);

const options = () => ({
    query: form.query.value,
    replacement: form.replacement.value,
    mask: form.mask.value.trim(),
    matchCase: form.querySelector('[data-option="matchCase"]').getAttribute('aria-pressed') === 'true',
    word: form.querySelector('[data-option="word"]').getAttribute('aria-pressed') === 'true',
    regex: form.querySelector('[data-option="regex"]').getAttribute('aria-pressed') === 'true',
});

const highlight = (text, pattern) => {
    const out = [];
    let at = 0;
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
        if (!match[0]) break;
        out.push(text.slice(at, match.index), el('mark', {}, match[0]));
        at = match.index + match[0].length;
    }
    out.push(text.slice(at));
    return out;
};

let generation = 0;
const find = async () => {
    const current = options();
    const mine = ++generation;
    if (!current.query) { results.replaceChildren(); return; }
    let pattern;
    try { pattern = searchPattern(current); } catch { results.replaceChildren(el('p.muted', {}, 'Invalid regular expression')); return; }
    results.replaceChildren(el('p.muted', {}, 'Searching…'));
    const dir = scope || app.root;
    const matches = await busy('Find in files', () => searchText(current, dir)) ?? [];
    if (mine !== generation) return;
    const groups = Map.groupBy(matches, (match) => match.path);
    results.replaceChildren(el('p.muted', {}, `${matches.length}${matches.length >= 2000 ? '+' : ''} matches in ${groups.size} files${scope ? ` (in ${relative(scope)})` : ''}`),
        ...[...groups].map(([path, items]) => {
            const full = join(dir, path);
            return el('details.result-file', { open: true }, el('summary', {}, el('strong', {}, path.split('/').pop()), el('span.muted', {}, ` ${relative(full)} · ${items.length}`)),
                el('ul', {}, items.map((match) => el('li', {}, el('button.result', { type: 'button', onclick: () => openFile(full, { line: match.line, col: match.col }) },
                    el('span.line-no', {}, String(match.line)), el('code', {}, highlight(match.text.trimStart().slice(0, 300), pattern)))))));
        }));
};

const replaceAll = async () => {
    const current = options();
    if (!current.query) return;
    const pattern = searchPattern(current);
    const dir = scope || app.root;
    const matches = await searchText(current, dir, 100000);
    const files = [...new Set(matches.map((match) => join(dir, match.path)))];
    if (!files.length) return toast('No matches.');
    if (!(await confirmAction('Replace in files', `Replace ${matches.length} matches in ${files.length} files with “${current.replacement}”?`, 'Replace all', true))) return;
    let changed = 0;
    for (const path of files) {
        const open = openDocs().find((doc) => doc.path === path);
        if (open) {
            const { view } = [...open.editors][0];
            const text = view.state.doc.toString();
            const next = text.replace(pattern, current.replacement);
            if (next !== text) { view.dispatch({ changes: { from: 0, to: text.length, insert: next } }); await saveDoc(open); changed++; }
            continue;
        }
        try {
            const file = await fs.read(app.target, path);
            const next = file.content.replace(pattern, current.replacement);
            if (next !== file.content) { await fs.write(app.target, path, next, file.hash); changed++; }
        } catch (error) {
            toast(`${relative(path)}: ${error?.message ?? error}`, 'error');
        }
    }
    toast(`Replaced in ${changed} files.`);
    emit('saved');
    find();
};

let timer;
export const mountFind = (container) => {
    form = el('form.find-form', { onsubmit: (event) => { event.preventDefault(); find(); } },
        el('div.find-row', {}, el('input.in', { name: 'query', type: 'search', placeholder: 'Find in files', 'aria-label': 'Find in files', spellcheck: 'false',
            oninput: () => { clearTimeout(timer); timer = setTimeout(find, 350); } }),
        toggle('matchCase', 'Aa', 'Match case'), toggle('word', 'W', 'Whole words'), toggle('regex', '.*', 'Regular expression')),
        el('div.find-row', {}, el('input.in', { name: 'replacement', placeholder: 'Replace with', 'aria-label': 'Replace with', spellcheck: 'false' }),
            el('button.btn', { type: 'button', onclick: replaceAll }, 'Replace all')),
        el('div.find-row', {}, el('input.in', { name: 'mask', placeholder: 'File mask, e.g. *.js, *.ts', 'aria-label': 'File mask', onchange: find }),
            el('button.btn', { type: 'button', name: 'scope', hidden: true, onclick: () => { scope = ''; form.scope.hidden = true; find(); } }, 'Whole project')));
    results = el('div.find-results', { role: 'region', 'aria-label': 'Search results' });
    container.append(el('div.view-head', {}, el('h2', {}, 'Find in Files')), el('div.view-body', {}, form, results));
    on('find-in', (dir) => { scope = dir === app.root ? '' : dir; form.scope.hidden = !scope; emit('show-view', 'find'); focusFind(); find(); });
    on('project', () => { scope = ''; results.replaceChildren(); });
};

export const focusFind = (replace = false, text = '') => {
    if (text && !text.includes('\n')) form.query.value = text;
    (replace ? form.replacement : form.query).focus();
    form.query.select();
    if (form.query.value) find();
};
