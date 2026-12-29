// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
export type GitRun = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export type SyncBaseResult =
    | { ok: true; merged: boolean }
    | { ok: false; conflicts: string[]; detail: string };

const DETAIL_MAX = 300;

/** For a checkout with no git identity (a headless runner): the merge commit needs one. */
const FALLBACK_IDENTITY = ['-c', 'user.name=Atlas', '-c', 'user.email=atlas@localhost'];

function detailOf(r: { stdout: string; stderr: string }): string {
    // A remote URL can embed a token (`https://user:token@host`); never pass it on.
    return (r.stderr.trim() || r.stdout.trim()).replace(/\/\/[^/@\s]+@/g, '//***@').slice(0, DETAIL_MAX);
}

/**
 * Merges `origin/<base>` into the checked-out branch. A failed merge is always
 * aborted so the checkout is left as it was; `conflicts` is empty when the
 * fetch or the merge failed for a reason other than conflicting paths.
 */
export async function syncWithBase(git: GitRun, base: string): Promise<SyncBaseResult> {
    if (!base || base.startsWith('-')) return { ok: false, conflicts: [], detail: `invalid default branch name ${JSON.stringify(base)}` };

    const head = await git(['rev-parse', 'HEAD']);
    if (head.code !== 0) return { ok: false, conflicts: [], detail: detailOf(head) };
    const before = head.stdout.trim();

    const fetch = await git(['fetch', 'origin', base]);
    if (fetch.code !== 0) return { ok: false, conflicts: [], detail: detailOf(fetch) };

    const identity = (await git(['var', 'GIT_COMMITTER_IDENT'])).code === 0 ? [] : FALLBACK_IDENTITY;
    const merge = await git([...identity, 'merge', '--no-edit', `origin/${base}`]);
    if (merge.code !== 0) {
        const unmerged = await git(['diff', '--name-only', '--diff-filter=U']);
        const conflicts = unmerged.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
        await git(['merge', '--abort']);
        return { ok: false, conflicts, detail: detailOf(merge) };
    }

    const after = await git(['rev-parse', 'HEAD']);
    if (after.code !== 0) return { ok: false, conflicts: [], detail: detailOf(after) };
    return { ok: true, merged: after.stdout.trim() !== before };
}

export function fileList(files: string[]): string {
    const shown = files.slice(0, 5).join(', ');
    return files.length > 5 ? `${shown} and ${files.length - 5} more` : shown;
}

/**
 * Why the checkout holds a merge the owner has not finished (a merge still in
 * progress, unresolved paths, or conflict markers since `origin/<base>`), or
 * null. Delivery must not commit and push that.
 */
export async function unfinishedMerge(git: GitRun, base: string): Promise<string | null> {
    const unmerged = (await git(['diff', '--name-only', '--diff-filter=U'])).stdout.split('\n').map((l) => l.trim()).filter(Boolean);
    if (unmerged.length) return `unresolved conflicts in ${fileList(unmerged)}`;
    if ((await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0) return 'a merge is in progress';
    if (!base || base.startsWith('-')) return null;
    const check = await git(['diff', '--check', `origin/${base}`]);
    const marked = [...new Set([...check.stdout.matchAll(/^(.+):\d+: leftover conflict marker$/gm)].map((m) => m[1] ?? ''))];
    return marked.length ? `conflict markers left in ${fileList(marked)}` : null;
}
