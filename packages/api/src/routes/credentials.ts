// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { App } from '../http/app.js';
import { auditFrom } from '../services/audit.js';
import { CreateCredentialSchema, ListCredentialReposQuerySchema, UpdateCredentialSchema } from '@atlas/shared';
import { listCredentialRepos } from '../services/git-providers/index.js';
import {
    credentialsService,
    stripSecretsForApi,
    CredentialValidationError,
} from '../services/credentials.js';
import { refreshCredential } from '../services/github-app-tokens.js';
import { ApiError } from '../utils/errors.js';
import { assertTokenClean, bitbucketDcHost } from '../services/git-providers/provider-id.js';

export async function credentialsRoutes(app: App) {
    app.get('/api/credentials', async (_req, reply) => {
        const rows = await credentialsService.list();
        return reply.send(rows.map(stripSecretsForApi));
    });

    app.get('/api/credentials/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const c = await credentialsService.get(id);
        if (!c) throw new ApiError('not_found', 'Credential not found', 404);
        return reply.send(stripSecretsForApi(c));
    });

    // The Add repo picker: what this credential can see on its host. Project
    // admins add repos, so the rule checks the project named in the query.
    app.get('/api/credentials/:id/repos', async (req, reply) => {
        const { id } = req.params as { id: string };
        const { q } = ListCredentialReposQuerySchema.parse(req.query);
        return reply.send(await listCredentialRepos(id, q));
    });

    // On-demand reveal for a stored PAT. Every read route strips the
    // ciphertext (stripSecretsForApi), so the Credentials modal's eye icon
    // had nothing to show: it toggled the input type over a permanently
    // empty field. Mirrors the shared-secrets read model —
    // GET /api/environment-secrets/:key/value — signed-in org admins only,
    // never a run token, and the audit log line, because reveal is an auditable action.
    //
    // PAT only. A `github_app` row's token is an ephemeral minted
    // installation token that rotates on its own, so revealing it tells the
    // Owner nothing they can act on and would hand out a live credential
    // that outlives the click.
    app.get('/api/credentials/:id/token', async (req, reply) => {
        const { id } = req.params as { id: string };
        const cred = await credentialsService.get(id);
        if (!cred) throw new ApiError('not_found', 'Credential not found', 404);
        if (cred.kind !== 'pat') {
            throw new ApiError('validation_error', 'Only pat credentials can be revealed', 400);
        }
        const value = await credentialsService.getToken(id);
        req.log.info(
            { tag: 'secret_reveal', scope: 'credential', credential_id: id },
            'secret revealed'
        );
        await auditFrom(req, 'credential.reveal', { type: 'credential', id });
        return reply.send({ id, value });
    });

    app.post('/api/credentials', async (req, reply) => {
        const body = CreateCredentialSchema.parse(req.body);
        if (body.kind === 'pat') assertTokenClean(body.label, body.token);
        // Its token could go nowhere: git auth refuses a Data Center credential with no host.
        if (body.host === 'bitbucket_dc' && !bitbucketDcHost()) {
            throw new ApiError('validation_error', 'Bitbucket Data Center is not configured on this server: set ATLAS_BITBUCKET_DC_HOST and restart, then add the credential.', 400);
        }
        try {
            const cred =
                body.kind === 'pat'
                    ? await credentialsService.create({
                          label: body.label,
                          host: body.host,
                          kind: 'pat',
                          username: body.username,
                          token: body.token,
                          scope: body.scope,
                          expires_at: body.expires_at,
                          // The commit author for this PAT; dropping these here
                          // silently lost the identity typed into the form.
                          human_name: body.human_name ?? null,
                          human_email: body.human_email ?? null,
                      })
                    : await credentialsService.create({
                          label: body.label,
                          host: body.host,
                          kind: 'github_app',
                          bot_info_path: body.bot_info_path,
                          bot_info: body.bot_info,
                          app_installation_owner: body.app_installation_owner,
                          scope: body.scope,
                          human_name: body.human_name ?? null,
                          human_email: body.human_email ?? null,
                          human_gh_login: body.human_gh_login ?? null,
                      });
            await auditFrom(req, 'credential.create', { type: 'credential', id: cred.id }, { kind: cred.kind, host: cred.host, label: cred.label });
            return reply.status(201).send(stripSecretsForApi(cred));
        } catch (err) {
            if (err instanceof CredentialValidationError) {
                throw new ApiError('validation_error', err.message, 400);
            }
            throw err;
        }
    });

    app.patch('/api/credentials/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        const existing = await credentialsService.get(id);
        if (!existing) throw new ApiError('not_found', 'Credential not found', 404);
        const body = UpdateCredentialSchema.parse(req.body);
        if (body.token !== undefined) assertTokenClean(body.label ?? existing.label, body.token);
        try {
            const updated = await credentialsService.update(id, body);
            // Field names only: a rotated token must not reach the log.
            await auditFrom(req, 'credential.update', { type: 'credential', id }, { fields: Object.keys(body).sort() });
            return reply.send(stripSecretsForApi(updated));
        } catch (err) {
            if (err instanceof CredentialValidationError) {
                throw new ApiError('validation_error', err.message, 400);
            }
            throw err;
        }
    });

    app.delete('/api/credentials/:id', async (req, reply) => {
        const { id } = req.params as { id: string };
        if (!(await credentialsService.get(id)))
            throw new ApiError('not_found', 'Credential not found', 404);
        await credentialsService.delete(id);
        await auditFrom(req, 'credential.delete', { type: 'credential', id });
        return reply.status(204).send();
    });

    // Force-refresh a `github_app` credential now, bypassing the pre-warm
    // window. Returns the updated row (with ciphertext stripped) so the
    // UI can show the fresh expires_at without a separate GET.
    app.post(
        '/api/credentials/:id/refresh',
        async (req, reply) => {
            const { id } = req.params as { id: string };
            const cred = await credentialsService.get(id);
            if (!cred) throw new ApiError('not_found', 'Credential not found', 404);
            if (cred.kind !== 'github_app') {
                throw new ApiError(
                    'validation_error',
                    'Only github_app credentials can be refreshed',
                    400
                );
            }
            try {
                await refreshCredential(id);
            } catch (err) {
                // Classify well-known GitHub failures as 4xx so the UI can
                // surface an actionable message. Everything else falls
                // through to the default 500 handler. We match on the HTTP
                // status the ghGet/ghPost helpers embed in the message
                // (`-> 404`, `-> 401`, etc.) rather than substring-parsing
                // GitHub's human-readable body.
                const msg = err instanceof Error ? err.message : String(err);
                const statusMatch = /->\s*(\d{3})/.exec(msg);
                const ghStatus = statusMatch ? Number(statusMatch[1]) : null;
                // Strip GitHub's raw response body from the caller-facing
                // message; keep only the prefix + status so we don't echo
                // installation topology or rate-limit correlation ids.
                const safeMsg = msg.split(/:\s+/)[0]!;
                if (ghStatus === 401 || ghStatus === 403) {
                    throw new ApiError(
                        'validation_error',
                        `GitHub rejected the App JWT — check the private key and app id (${safeMsg})`,
                        400
                    );
                }
                if (ghStatus === 404) {
                    throw new ApiError(
                        'validation_error',
                        `GitHub could not find the App installation on the configured owner — check app_installation_owner (${safeMsg})`,
                        400
                    );
                }
                throw err;
            }
            const fresh = await credentialsService.get(id);
            // reason: refreshCredential succeeded without throwing, so the
            // row still exists — a concurrent DELETE mid-refresh is not a
            // supported race in this personal-install service.
            return reply.send(stripSecretsForApi(fresh!));
        }
    );
}
