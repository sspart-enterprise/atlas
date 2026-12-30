// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { IGitIdentityChoices } from '@atlas/shared';
import { db } from '../db/kysely-client.js';

// A person's choice of git identity per project (ADR 0066). The identities
// themselves live on runners; this only stores names.

export async function getGitIdentities(userId: string): Promise<IGitIdentityChoices> {
    const rows = await db.selectFrom('user_git_identities').select(['project_id', 'identity']).where('user_id', '=', userId).execute();
    return {
        default: rows.find((r) => r.project_id === null)?.identity ?? null,
        projects: Object.fromEntries(rows.flatMap((r) => (r.project_id === null ? [] : [[r.project_id, r.identity]]))),
    };
}

/** `projectId` null sets the default; `identity` null is the machine's own login. */
export async function setGitIdentity(userId: string, projectId: string | null, identity: string | null): Promise<void> {
    await db
        .insertInto('user_git_identities')
        .values({ id: `${userId}:${projectId ?? ''}`, user_id: userId, project_id: projectId, identity })
        .onConflict((oc) => oc.column('id').doUpdateSet({ identity }))
        .execute();
    await kick();
}

/** Back to the person's default for this project. */
export async function clearGitIdentity(userId: string, projectId: string): Promise<void> {
    await db.deleteFrom('user_git_identities').where('user_id', '=', userId).where('project_id', '=', projectId).execute();
    await kick();
}

/** A Task waiting for a runner with the old identity may start now. */
async function kick(): Promise<void> {
    // Dynamic: workflow-engine → runner-exec → this module is a cycle.
    const { kickWorkflowDispatch } = await import('./workflow-engine.js');
    void kickWorkflowDispatch('git_identity_updated');
}

/** The identity a person's work in a project uses: the project's own choice, else their default. */
export async function gitIdentityFor(userId: string | null, projectId: string | null): Promise<string | null> {
    if (!userId) return null;
    const { default: fallback, projects } = await getGitIdentities(userId);
    return projectId !== null && Object.hasOwn(projects, projectId) ? (projects[projectId] ?? null) : fallback;
}

/** Identities are GitHub logins: a repo elsewhere keeps the machine's own login. */
export async function takesIdentity(gitUrl: string | null): Promise<boolean> {
    if (!gitUrl) return false;
    // Loaded on use: runner-rpc's import graph must not hold the provider records.
    const { providerFor } = await import('./git-providers/index.js');
    return providerFor(gitUrl).id === 'github';
}
