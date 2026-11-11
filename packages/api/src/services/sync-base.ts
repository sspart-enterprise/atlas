export type GitRun = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export type SyncBaseResult =
    | { ok: true; merged: boolean }
    | { ok: false; conflicts: string[]; detail: string };

const DETAIL_MAX = 300;

function detailOf(r: { stdout: string; stderr: string }): string {
    return (r.stderr.trim() || r.stdout.trim()).slice(0, DETAIL_MAX);
}

/**
 * Merges `origin/<base>` into the checked-out branch. A failed merge is always
 * aborted so the checkout is left as it was; `conflicts` is empty when the
 * fetch or the merge failed for a reason other than conflicting paths.
 */
export async function syncWithBase(git: GitRun, base: string): Promise<SyncBaseResult> {
    const before = (await git(['rev-parse', 'HEAD'])).stdout.trim();

    const fetch = await git(['fetch', 'origin', base]);
    if (fetch.code !== 0) return { ok: false, conflicts: [], detail: detailOf(fetch) };

    const merge = await git(['merge', '--no-edit', `origin/${base}`]);
    if (merge.code !== 0) {
        const unmerged = await git(['diff', '--name-only', '--diff-filter=U']);
        const conflicts = unmerged.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
        await git(['merge', '--abort']);
        return { ok: false, conflicts, detail: detailOf(merge) };
    }

    const after = (await git(['rev-parse', 'HEAD'])).stdout.trim();
    return { ok: true, merged: after !== before };
}
