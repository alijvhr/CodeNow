/* Contract: pure parsers for git output: porcelain status, branch tracking line, and commit-graph lanes for the log. */

const conflictCodes = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

/** Parses `git status --porcelain=v1 -z -b`. */
export const parseStatus = (output) => {
    const fields = output.split('\0');
    const result = { branch: '', upstream: '', ahead: 0, behind: 0, detached: false, files: [] };
    let index = 0;
    if (fields[0]?.startsWith('## ')) {
        const head = fields[0].slice(3);
        index = 1;
        const tracking = /\[(?:ahead (\d+))?(?:, )?(?:behind (\d+))?(?:gone)?\]$/.exec(head);
        result.ahead = Number(tracking?.[1] ?? 0);
        result.behind = Number(tracking?.[2] ?? 0);
        const names = head.replace(/\s*\[.*\]$/, '');
        if (names.startsWith('No commits yet on ') || names.startsWith('Initial commit on ')) result.branch = names.split(' on ').pop();
        else if (names.startsWith('HEAD (no branch)')) result.detached = true;
        else [result.branch, result.upstream = ''] = names.split('...');
    }
    for (; index < fields.length; index++) {
        const field = fields[index];
        if (field.length < 4) continue;
        const code = field.slice(0, 2);
        const path = field.slice(3);
        const entry = { code, path, staged: code[0] !== ' ' && code[0] !== '?', state: stateOf(code) };
        if (code[0] === 'R' || code[0] === 'C') entry.from = fields[++index];
        result.files.push(entry);
    }
    return result;
};

export const stateOf = (code) => {
    if (conflictCodes.has(code)) return 'conflict';
    if (code === '??') return 'untracked';
    if (code === '!!') return 'ignored';
    if (code.includes('D')) return 'deleted';
    if (code[0] === 'A') return 'added';
    if (code[0] === 'R' || code[0] === 'C') return 'renamed';
    return 'modified';
};

/** Lays commits out in lanes: each row gets the node column and line segments (x1, y1, x2, y2 in lane/row units 0..1). */
export const graphLanes = (commits) => {
    let lanes = [];
    return commits.map((commit) => {
        let col = lanes.indexOf(commit.hash);
        if (col < 0) {
            col = lanes.indexOf(null);
            if (col < 0) col = lanes.length;
            lanes[col] = commit.hash;
        }
        const before = lanes.slice();
        const segments = [];
        before.forEach((hash, lane) => {
            if (hash === null || hash === undefined) return;
            if (hash === commit.hash) segments.push([lane, 0, col, 0.5]);
            else segments.push([lane, 0, lane, 1]);
        });
        const next = before.map((hash) => (hash === commit.hash ? null : hash));
        const [first, ...others] = commit.parents;
        // A parent may sit in two lanes for a while; they converge on its row.
        if (first) { next[col] = first; segments.push([col, 0.5, col, 1]); }
        for (const parent of others) {
            let lane = next.indexOf(parent);
            if (lane < 0) {
                lane = next.indexOf(null);
                if (lane < 0) lane = next.length;
                next[lane] = parent;
            }
            segments.push([col, 0.5, lane, 1]);
        }
        while (next.length && (next.at(-1) === null || next.at(-1) === undefined)) next.pop();
        lanes = next;
        return { col, segments, width: Math.max(before.length, next.length, col + 1) };
    });
};

/** Parses `git log --format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e`. */
export const parseLog = (output) => output.split('\x1e').map((record) => record.replace(/^\n/, '')).filter(Boolean).map((record) => {
    const [hash, parents, author, email, time, refs, subject] = record.split('\x1f');
    return { hash, parents: parents ? parents.split(' ') : [], author, email, time: Number(time) * 1000, refs: refs ? refs.split(', ').filter(Boolean) : [], subject };
});

/** Parses `git diff --name-status -z` (renames and copies carry the old path first). */
export const parseNameStatus = (output) => {
    const fields = output.split('\0');
    const files = [];
    for (let index = 0; index < fields.length; index++) {
        const code = fields[index][0];
        if (!code) continue;
        const from = code === 'R' || code === 'C' ? fields[++index] : undefined;
        files.push({ code, path: fields[++index], ...(from ? { from } : {}) });
    }
    return files;
};

/** Parses `git for-each-ref --format=%(refname)%1f%(refname:short)%1f%(upstream:short)%1f%(upstream:track)` of heads and remotes. */
export const parseRefs = (output) => output.split('\n').filter(Boolean).map((line) => line.split('\x1f'))
    .filter(([ref]) => !/^refs\/remotes\/.+\/HEAD$/.test(ref))
    .map(([ref, name, upstream = '', track = '']) => ({ remote: ref.startsWith('refs/remotes/'), name, upstream, track }));

/** Branch names from `git reflog --format=%gs`, most recently checked out first. */
export const parseRecent = (output) => [...new Set(output.split('\n').flatMap((line) => {
    const match = /^checkout: moving from (\S+) to (\S+)$/.exec(line);
    return match ? [match[2], match[1]] : [];
}))];
