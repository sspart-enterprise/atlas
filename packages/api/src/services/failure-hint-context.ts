// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Loads what `failureHint` needs (ADR 0049): runners, the repo's credential and host, admin names.
// Kept apart from `failure-hints.ts` so that module stays pure.

import { db } from '../db/kysely-client.js';
import { iso } from '../utils/iso.js';
import type { IFailureHint } from '@atlas/shared';
import { hintForOthers, runForViewer, type IHintContext } from './failure-hints.js';
import { urlHost } from './git-providers/provider-id.js';
import { normalizeCapabilities } from './runner-capabilities.js';
import { onlineRunnerIds } from './runner-rpc.js';

export async function loadHintContext(o: {
    viewerOrgAdmin: boolean;
    ownerUserId: string | null;
    runId?: string;
    projectId?: string | null;
    repoId?: string | null;
}): Promise<IHintContext> {
    const run = o.runId
        ? await db.selectFrom('workflow_runs').select(['runner_id', 'workflow_id', 'project_id', 'repo_ids']).where('id', '=', o.runId).executeTakeFirst()
        : undefined;
    const projectId = o.projectId ?? run?.project_id ?? null;
    const repoId = o.repoId ?? run?.repo_ids[0] ?? null;

    const [admins, runnerRows, repo] = await Promise.all([
        db
            .selectFrom('users')
            .select('display_name')
            .where('org_role', '=', 'admin')
            .where('status', '=', 'active')
            .orderBy('display_name')
            .limit(3)
            .execute(),
        run?.runner_id || o.ownerUserId
            ? db
                  .selectFrom('runners')
                  .select(['id', 'name', 'last_seen_at', 'capabilities'])
                  .where('revoked_at', 'is', null)
                  .where((eb) =>
                      eb.or([
                          ...(run?.runner_id ? [eb('id', '=', run.runner_id)] : []),
                          ...(o.ownerUserId ? [eb('user_id', '=', o.ownerUserId)] : []),
                      ]),
                  )
                  .orderBy('last_seen_at', (ob) => ob.desc().nullsLast())
                  .execute()
            : [],
        repoId || projectId
            ? db
                  .selectFrom('project_repos as r')
                  .leftJoin('credentials as c', 'c.id', 'r.credential_id')
                  .select(['r.git_url', 'c.id as credential_id', 'c.label as credential_label'])
                  .$if(Boolean(repoId), (q) => q.where('r.id', '=', repoId as string))
                  .$if(!repoId, (q) => q.where('r.project_id', '=', projectId as string).orderBy('r.position'))
                  .limit(1)
                  .executeTakeFirst()
            : undefined,
    ]);
    // Loaded on use, as runner-exec does: the provider records stay out of runner-rpc's import graph.
    const provider = repo ? (await import('./git-providers/index.js')).providerFor(repo.git_url).id : null;
    const online = new Set(onlineRunnerIds());
    const runners = runnerRows
        .map((r) => ({ id: r.id, name: r.name, online: online.has(r.id), last_seen_at: iso(r.last_seen_at), capabilities: normalizeCapabilities(r.capabilities) }))
        // The run's runner first; the rest keep last_seen desc.
        .sort((a, b) => Number(b.id === run?.runner_id) - Number(a.id === run?.runner_id));

    return {
        now: new Date(),
        viewerOrgAdmin: o.viewerOrgAdmin,
        admins: admins.map((a) => a.display_name),
        runners,
        credential: repo?.credential_id ? { id: repo.credential_id, name: repo.credential_label ?? repo.credential_id } : null,
        provider,
        host: repo ? (urlHost(repo.git_url)?.replace(/:\d+$/, '') ?? null) : null,
        projectId,
        workflowId: run?.workflow_id ?? null,
        ownerless: !o.ownerUserId,
    };
}

type RunWithHint = { id: string; park_hint: IFailureHint | null; children?: Array<{ id: string; park_hint: IFailureHint | null }> };

/**
 * Runs as this viewer may read their park hints (F16 and F17, reviews M2, M3): `/admin` links only
 * for an org admin, and the runner's name, link and command only for the Task owner or an org admin.
 */
export async function runsForViewer<T extends RunWithHint>(runs: T[], viewer: { id: string | null; orgAdmin: boolean }): Promise<T[]> {
    if (viewer.orgAdmin) return runs;
    const ids = runs.flatMap((r) => [r, ...(r.children ?? [])]).filter((r) => r.park_hint).map((r) => r.id);
    if (ids.length === 0) return runs;
    // The same owner parkHint used: the Task's owner, else whoever started the run.
    const rows = await db
        .selectFrom('workflow_runs as wr')
        .leftJoin('items as i', 'i.id', 'wr.item_id')
        .select(['wr.id', 'i.owner_user_id', 'wr.started_by_user_id'])
        .where('wr.id', 'in', ids)
        .execute();
    const ownerOf = new Map(rows.map((r) => [r.id, r.owner_user_id ?? r.started_by_user_id]));
    const others = [...new Set([...ownerOf.values()].filter((o): o is string => !!o && o !== viewer.id))];
    const names = new Map(
        others.length === 0 ? [] : (await db.selectFrom('users').select(['id', 'display_name']).where('id', 'in', others).execute()).map((u) => [u.id, u.display_name]),
    );
    const view = (r: { id: string; park_hint: IFailureHint | null }): IFailureHint | null => {
        const owner = ownerOf.get(r.id) ?? null;
        if (!r.park_hint || (owner && owner === viewer.id)) return r.park_hint;
        return hintForOthers(r.park_hint, owner ? (names.get(owner) ?? 'The owner') : null);
    };
    return runs.map((r) =>
        runForViewer(
            {
                ...r,
                park_hint: view(r),
                ...(r.children ? { children: r.children.map((c) => ({ ...c, park_hint: view(c) })) } : {}),
            },
            false,
        ),
    );
}
