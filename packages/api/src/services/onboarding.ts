// `GET /api/onboarding` (Wave 11): the Get started checklist, worked out from data on every read.
// Booleans only, plus the caller's own runner (F18): a shared runner's id or name, and anything
// from a project the caller cannot see, never leave here. Admin steps are computed for admins only.

import type { IOnboardingStatus, IOnboardingStep } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { getAuthConfig } from './auth.js';
import { scopeProjects, scopeProjectsOrNull } from './authz.js';
import { getLicenseStatus } from './license.js';
import { normalizeCapabilities } from './runner-capabilities.js';
import { onlineRunnerIds } from './runner-rpc.js';

const AI_CLIS = ['claude', 'copilot', 'codex', 'gemini', 'opencode'] as const;

export async function onboardingStatus(user: { id: string; orgAdmin: boolean }, visible: readonly string[] | null): Promise<IOnboardingStatus> {
    const online = onlineRunnerIds();
    const runnersQuery = () =>
        db.selectFrom('runners').select(['id', 'name', 'capabilities']).where('revoked_at', 'is', null).orderBy('last_seen_at', (ob) => ob.desc().nullsLast());
    /** The most recently seen online runner the query finds. */
    const onlineRunners = (q: ReturnType<typeof runnersQuery>) => (online.length === 0 ? Promise.resolve(undefined) : q.where('id', 'in', online).executeTakeFirst());

    const [own, shared, sharedProject, projectCount, firstPr, quick, admin] = await Promise.all([
        onlineRunners(runnersQuery().where('user_id', '=', user.id)),
        onlineRunners(runnersQuery().where('user_id', 'is', null)),
        // A shared runner counts only when a project the caller can see lets its work use one.
        db.selectFrom('projects').select('id').where('shared_runners', '=', true).$call((q) => scopeProjects(q, 'id', visible)).executeTakeFirst(),
        user.orgAdmin ? db.selectFrom('projects').select('id').executeTakeFirst() : Promise.resolve(undefined),
        db
            .selectFrom('items as i')
            .select('i.id')
            .where('i.owner_user_id', '=', user.id)
            .where(({ or, eb, exists, selectFrom }) =>
                or([
                    eb('i.pr_url', 'is not', null),
                    exists(selectFrom('item_external_links as l').select('l.id').whereRef('l.item_id', '=', 'i.id').where('l.link_kind', 'in', ['pull_request', 'branch'])),
                ]),
            )
            .executeTakeFirst(),
        db
            .selectFrom('workflows')
            .select('id')
            .where('input_kind', '=', 'item')
            .where('marketplace_source_id', '=', 'quick')
            .$call((q) => scopeProjectsOrNull(q, 'project_id', visible))
            .orderBy('created_at')
            .executeTakeFirst(),
        user.orgAdmin
            ? Promise.all([
                  getAuthConfig(),
                  getLicenseStatus(true),
                  db.selectFrom('credentials').select('id').executeTakeFirst(),
              ])
            : Promise.resolve(null),
    ]);

    const runner = own ?? (sharedProject ? shared : undefined);
    const caps = normalizeCapabilities(runner?.capabilities);
    const steps: IOnboardingStep[] = [
        { id: 'runner', done: Boolean(runner) },
        { id: 'cli', done: Boolean(caps && !caps.simulated && AI_CLIS.some((c) => caps[c] && caps.logged_in[c] !== false)) },
        { id: 'project', done: user.orgAdmin ? Boolean(projectCount) : (visible?.length ?? 0) > 0 },
        { id: 'first_pr', done: Boolean(firstPr) },
    ];
    if (admin) {
        const [auth, license, credential] = admin;
        steps.push(
            { id: 'sso', done: auth.oidc_enabled || auth.saml_enabled },
            { id: 'license', done: ['valid', 'expiring'].includes(license.detail?.state ?? '') },
            { id: 'git_credential', done: Boolean(credential) },
        );
    }
    return {
        steps,
        runner_id: own?.id ?? null,
        runner_name: own?.name ?? null,
        runner_simulated: caps?.simulated ?? false,
        quick_workflow_id: quick?.id ?? null,
    };
}
