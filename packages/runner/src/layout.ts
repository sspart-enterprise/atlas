// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { join } from 'node:path';
import type { IRunnerCheckoutRef, IRunnerRepo } from '@atlas/shared';

export interface ICheckoutLayout {
    /** The agents' cwd. */
    cwd: string;
    /** Each repo's checkout of the branch. */
    paths: Record<string, string>;
    /** Set for a multi-repo Task: the folder holding the checkouts. */
    workspace: string | null;
}

/** Where a runner keeps its own clone of a repo (`runner_checkouts.path`). */
export function clonePath(workspace: string, repo: Pick<IRunnerRepo, 'id'>): string {
    return join(workspace, 'repos', repo.id);
}

function branchFolder(branch: string): string {
    return branch.replace(/[\\/:]/g, '__');
}

/**
 * The folders a run's checkout lives in. Deterministic, so every job about the
 * run finds the same folders from its repos and branch alone and the runner
 * keeps no per-run state. ADR 0017: several repos sit side by side in one
 * workspace folder, named by repo.
 */
export function checkoutLayout(workspace: string, ref: Pick<IRunnerCheckoutRef, 'repos' | 'branch'>): ICheckoutLayout {
    const folder = branchFolder(ref.branch);
    const [only] = ref.repos;
    if (ref.repos.length === 1 && only) {
        const path = join(workspace, 'worktrees', only.id, folder);
        return { cwd: path, paths: { [only.id]: path }, workspace: null };
    }
    const ws = join(workspace, 'worktrees', 'ws', folder);
    return { cwd: ws, paths: Object.fromEntries(ref.repos.map((r) => [r.id, join(ws, r.name)])), workspace: ws };
}
