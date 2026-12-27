/* Contract: parse git conflict markers (merge or diff3 style) and resolve the conflicts a line-level three-way merge can settle, as JetBrains' "resolve simple conflicts" does. */

const marker = (line, char) => line.startsWith(char.repeat(7)) && (line.length === 7 || /[\s]/.test(line[7]));

/** Splits text into plain line runs and conflict blocks; `base` is null without diff3 markers. */
export const parseConflicts = (text) => {
    const lines = text.split('\n');
    const parts = [];
    let plain = [];
    for (let i = 0; i < lines.length; i++) {
        if (!marker(lines[i], '<')) { plain.push(lines[i]); continue; }
        const start = i;
        const block = { type: 'conflict', ours: [], base: null, theirs: [], oursLabel: lines[i].slice(8), theirsLabel: '' };
        let side = 'ours';
        let closed = false;
        for (i++; i < lines.length; i++) {
            const line = lines[i];
            if (side === 'ours' && marker(line, '|')) { side = 'base'; block.base = []; continue; }
            if (side !== 'theirs' && marker(line, '=')) { side = 'theirs'; continue; }
            if (side === 'theirs' && marker(line, '>')) { block.theirsLabel = line.slice(8); closed = true; break; }
            block[side].push(line);
        }
        if (!closed) { plain.push(...lines.slice(start)); break; }
        if (plain.length) parts.push({ type: 'text', lines: plain });
        plain = [];
        parts.push(block);
    }
    if (plain.length || !parts.length) parts.push({ type: 'text', lines: plain });
    return parts;
};

/** The base ranges each side replaced: [{ start, end, lines }] in base line numbers. */
export const diffHunks = (base, side) => {
    const n = base.length;
    const m = side.length;
    if (n * m > 4_000_000) return null;
    const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            table[i][j] = base[i] === side[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
        }
    }
    const hunks = [];
    let i = 0;
    let j = 0;
    let open = null;
    const flush = () => { if (open) hunks.push(open); open = null; };
    while (i < n || j < m) {
        if (i < n && j < m && base[i] === side[j]) { flush(); i++; j++; continue; }
        open ??= { start: i, end: i, lines: [] };
        if (j < m && (i === n || table[i][j + 1] >= table[i + 1][j])) open.lines.push(side[j++]);
        else open.end = ++i;
    }
    flush();
    return hunks;
};

const same = (a, b) => a.length === b.length && a.every((line, index) => line === b[index]);
const squash = (lines) => lines.join('\n').replace(/\s+/g, ' ').trim();

/** A line-level three-way merge; null when both sides changed the same base lines differently. */
export const merge3 = (base, ours, theirs) => {
    const a = diffHunks(base, ours);
    const b = diffHunks(base, theirs);
    if (!a || !b) return null;
    const all = [];
    for (const hunk of a) {
        // Edits clash when their base ranges overlap or both start at the same line; adjacent edits merge.
        const clash = b.find((other) => (hunk.start < other.end && other.start < hunk.end) || hunk.start === other.start);
        if (clash && !(clash.start === hunk.start && clash.end === hunk.end && same(clash.lines, hunk.lines))) return null;
        all.push(hunk);
    }
    for (const hunk of b) if (!a.some((other) => other.start === hunk.start && other.end === hunk.end)) all.push(hunk);
    all.sort((x, y) => x.start - y.start || x.end - y.end);
    const result = [];
    let at = 0;
    for (const hunk of all) {
        result.push(...base.slice(at, hunk.start), ...hunk.lines);
        at = hunk.end;
    }
    return [...result, ...base.slice(at)];
};

/** The resolved lines of one conflict block, or null if it needs a person. */
export const resolveBlock = ({ ours, base, theirs }) => {
    if (same(ours, theirs)) return ours;
    if (base) {
        if (same(ours, base)) return theirs;
        if (same(theirs, base)) return ours;
    }
    if (squash(ours) === squash(theirs)) return ours;
    return base ? merge3(base, ours, theirs) : null;
};

export const render = (parts) => parts.flatMap((part) => part.type === 'text' ? part.lines : [
    `<<<<<<< ${part.oursLabel}`.trimEnd(), ...part.ours,
    ...(part.base ? ['|||||||', ...part.base] : []),
    '=======', ...part.theirs, `>>>>>>> ${part.theirsLabel}`.trimEnd(),
]).join('\n');

/** Resolves every simple conflict; returns the new text and how many conflicts remain. */
export const autoResolve = (text) => {
    let resolved = 0;
    let remaining = 0;
    const parts = parseConflicts(text).map((part) => {
        if (part.type === 'text') return part;
        const lines = resolveBlock(part);
        if (!lines) { remaining++; return part; }
        resolved++;
        return { type: 'text', lines };
    });
    return { text: render(parts), resolved, remaining };
};

/** Picks a side for one conflict block: 'ours', 'theirs', 'both' or 'base'. */
export const choose = (text, index, side) => {
    let seen = -1;
    const parts = parseConflicts(text).map((part) => {
        if (part.type !== 'conflict' || ++seen !== index) return part;
        const lines = side === 'both' ? [...part.ours, ...part.theirs] : side === 'base' ? part.base ?? [] : part[side];
        return { type: 'text', lines };
    });
    return render(parts);
};

export const hasConflicts = (text) => parseConflicts(text).some((part) => part.type === 'conflict');
