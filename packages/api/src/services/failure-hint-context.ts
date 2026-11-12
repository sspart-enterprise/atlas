// Loads what `failureHint` needs (ADR 0049): runners, the repo's credential and host, admin names.
// Kept apart from `failure-hints.ts` so that module stays pure.

import { db } from '../db/kysely-client.js';
import { iso } from '../utils/iso.js';
import type { IHintContext } from './failure-hints.js';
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
        projectId,
        workflowId: run?.workflow_id ?? null,
    };
}
