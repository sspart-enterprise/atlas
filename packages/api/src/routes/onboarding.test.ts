// GET /api/onboarding (Wave 11): the Get started checklist. One done and one not-done case per
// rule, F8 (a signed-in person only), F18 (booleans only, never a shared runner's id or name) and
// quick_workflow_id from visible projects only.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IOnboardingStatus } from '@atlas/shared';

vi.mock('../services/license-key.js', async () => ({
    LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
}));

import { addMember, buildTestApp, createTestUser, runAs } from '../../tests/_auth.js';
import { SIMULATED_CAPS, connectFake, makeRunner, makeSharedRunner } from '../../tests/_fake-runner.js';
import { insertAgent, insertItem, insertProject } from '../../tests/_items.js';
import { daysFrom, testLicense } from '../../tests/_license.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { loadLicense } from '../services/license.js';
import { resetRunnerGateway } from '../services/runner-rpc.js';
import { hashRunnerToken } from '../services/runners.js';

let app: FastifyInstance;
let member: { id: string; cookie: string };
let admin: { id: string; cookie: string };

const REAL_CLI = { ...SIMULATED_CAPS, simulated: false, claude: true };

async function status(cookie: string): Promise<IOnboardingStatus> {
    const res = await app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    return res.json();
}
const done = (s: IOnboardingStatus) => Object.fromEntries(s.steps.map((x) => [x.id, x.done]));

beforeAll(async () => {
    app = await buildTestApp({ as: 'anonymous' });
    await app.ready();
});
beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    await loadLicense();
    const m = await createTestUser({ display_name: 'Mem' });
    const a = await createTestUser({ org_role: 'admin', display_name: 'Adm' });
    member = { id: m.user.id, cookie: m.cookie };
    admin = { id: a.user.id, cookie: a.cookie };
});
afterEach(() => resetRunnerGateway());
afterAll(async () => {
    await app.close();
    await closeTestDb();
});

describe('who may read it (F8)', () => {
    it('a signed-in person 200; anonymous 401; run, runner and SCIM tokens 403', async () => {
        expect((await app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie: member.cookie } })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: '/api/onboarding' })).statusCode).toBe(401);
        await insertAgent();
        expect((await app.inject({ method: 'GET', url: '/api/onboarding', headers: await runAs('agent-coder') })).statusCode).toBe(403);
        const runner = await makeRunner('laptop', member.id);
        await testDb.updateTable('runners').set({ token_hash: hashRunnerToken('atrn_onboarding') }).where('id', '=', runner.id).execute();
        expect((await app.inject({ method: 'GET', url: '/api/onboarding', headers: { authorization: 'Bearer atrn_onboarding' } })).statusCode).toBe(403);
        await testDb
            .insertInto('scim_tokens')
            .values({ id: 'st1', label: 'idp', token_hash: createHash('sha256').update('atsc_onboarding').digest('hex'), created_by: admin.id })
            .execute();
        expect((await app.inject({ method: 'GET', url: '/api/onboarding', headers: { authorization: 'Bearer atsc_onboarding' } })).statusCode).toBe(403);
    });
});

describe('steps', () => {
    it('a member gets exactly four steps and an org admin seven, in order', async () => {
        expect((await status(member.cookie)).steps.map((s) => s.id)).toEqual(['runner', 'cli', 'project', 'first_pr']);
        expect((await status(admin.cookie)).steps.map((s) => s.id)).toEqual(['runner', 'cli', 'project', 'first_pr', 'sso', 'license', 'git_credential']);
        expect(await status(member.cookie)).toEqual({
            steps: [
                { id: 'runner', done: false },
                { id: 'cli', done: false },
                { id: 'project', done: false },
                { id: 'first_pr', done: false },
            ],
            runner_id: null,
            runner_name: null,
            runner_simulated: false,
            quick_workflow_id: null,
        });
    });

    it('runner: an own online runner is done and named; an offline or revoked one is not', async () => {
        const offline = await makeRunner('desk', member.id);
        expect(done(await status(member.cookie)).runner).toBe(false);
        const laptop = await makeRunner('laptop', member.id);
        await connectFake(laptop, { capabilities: REAL_CLI });
        const s = await status(member.cookie);
        expect(s).toMatchObject({ runner_id: laptop.id, runner_name: 'laptop' });
        expect(done(s)).toMatchObject({ runner: true, cli: true });
        expect(s.runner_id).not.toBe(offline.id);
        await testDb.updateTable('runners').set({ revoked_at: new Date().toISOString() }).where('id', '=', laptop.id).execute();
        expect(await status(member.cookie)).toMatchObject({ runner_id: null, runner_name: null });
        expect(done(await status(member.cookie)).runner).toBe(false);
    });

    it('runner: an online shared runner counts only with a visible shared-runners project, and is never named (F18)', async () => {
        const shared = await makeSharedRunner('build-01');
        await connectFake(shared, { capabilities: REAL_CLI });
        await insertProject('p1', 'ATL');
        await addMember('p1', member.id, 'member');
        await insertProject('p2', 'OTH');
        await testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p2').execute();
        expect(done(await status(member.cookie))).toMatchObject({ runner: false, cli: false });
        await testDb.updateTable('projects').set({ shared_runners: true }).where('id', '=', 'p1').execute();
        const s = await status(member.cookie);
        expect(done(s)).toMatchObject({ runner: true, cli: true });
        expect(s).toMatchObject({ runner_id: null, runner_name: null });
        expect(JSON.stringify(s)).not.toContain(shared.id);
        expect(JSON.stringify(s)).not.toContain('build-01');
    });

    it.each([
        ['an AI CLI whose login was not checked', { claude: true, logged_in: { ...SIMULATED_CAPS.logged_in, claude: null } }, true],
        ['an AI CLI logged in', { gemini: true, logged_in: { ...SIMULATED_CAPS.logged_in, gemini: true } }, true],
        ['an AI CLI logged out', { codex: true, logged_in: { ...SIMULATED_CAPS.logged_in, codex: false } }, false],
        ['no AI CLI (ollama alone does not count)', { ollama: true, gh: true }, false],
    ])('cli: %s', async (_why, over, want) => {
        await connectFake(await makeRunner('laptop', member.id), { capabilities: { ...SIMULATED_CAPS, simulated: false, ...over } });
        expect(done(await status(member.cookie)).cli).toBe(want);
    });

    it('cli: a simulated runner leaves cli not done and says so', async () => {
        await connectFake(await makeRunner('laptop', member.id), { capabilities: { ...SIMULATED_CAPS, claude: true } });
        const s = await status(member.cookie);
        expect(done(s)).toMatchObject({ runner: true, cli: false });
        expect(s.runner_simulated).toBe(true);
    });

    it('project: an admin counts any project; a member only one they can see', async () => {
        await insertProject('p1', 'ATL');
        expect(done(await status(admin.cookie)).project).toBe(true);
        expect(done(await status(member.cookie)).project).toBe(false);
        await addMember('p1', member.id, 'viewer');
        expect(done(await status(member.cookie)).project).toBe(true);
    });

    it("first_pr: the caller's own item with a pr_url, a pull_request link or a branch link; someone else's does not count", async () => {
        await insertProject('p1', 'ATL');
        const owned = async (id: string, ownerId: string) => {
            await insertItem({ id, type: 'task', project_id: 'p1' });
            await testDb.updateTable('items').set({ owner_user_id: ownerId }).where('id', '=', id).execute();
        };
        await owned('ATL-1', admin.id);
        await testDb.updateTable('items').set({ pr_url: 'https://github.com/a/b/pull/1' }).where('id', '=', 'ATL-1').execute();
        expect(done(await status(member.cookie)).first_pr).toBe(false);
        await owned('ATL-2', member.id);
        await testDb.insertInto('item_external_links').values({ item_id: 'ATL-2', link_kind: 'jira_issue', url: 'https://j/1' }).execute();
        expect(done(await status(member.cookie)).first_pr).toBe(false);
        for (const kind of ['branch', 'pull_request'] as const) {
            await testDb.deleteFrom('item_external_links').execute();
            await testDb.insertInto('item_external_links').values({ item_id: 'ATL-2', link_kind: kind, url: `https://x/${kind}` }).execute();
            expect(done(await status(member.cookie)).first_pr).toBe(true);
        }
        await testDb.deleteFrom('item_external_links').execute();
        await testDb.updateTable('items').set({ pr_url: 'https://github.com/a/b/pull/2' }).where('id', '=', 'ATL-2').execute();
        expect(done(await status(member.cookie)).first_pr).toBe(true);
    });

    it('sso: OIDC or SAML fully configured', async () => {
        expect(done(await status(admin.cookie)).sso).toBe(false);
        await testDb.updateTable('org_settings').set({ sso_protocol: 'oidc', oidc_issuer: 'https://idp', oidc_client_id: 'c', oidc_client_secret_enc: 'enc' }).where('id', '=', 1).execute();
        expect(done(await status(admin.cookie)).sso).toBe(true);
        await testDb
            .updateTable('org_settings')
            .set({ sso_protocol: 'saml', saml_idp_entity_id: 'e', saml_idp_sso_url: 'https://idp/sso', saml_idp_certs: ['cert'] })
            .where('id', '=', 1)
            .execute();
        expect(done(await status(admin.cookie)).sso).toBe(true);
    });

    it.each([
        ['valid', 200, true],
        ['expiring', 10, true],
        ['grace', -2, false],
        ['read_only', -30, false],
    ])('license: %s', async (_state, days, want) => {
        await testDb.updateTable('org_settings').set({ license: testLicense({ expires_at: daysFrom(new Date(), days).toISOString() }) }).where('id', '=', 1).execute();
        await loadLicense();
        expect(done(await status(admin.cookie)).license).toBe(want);
    });

    it('license: none is not done', async () => {
        expect(done(await status(admin.cookie)).license).toBe(false);
    });

    it('git_credential: any server credential', async () => {
        expect(done(await status(admin.cookie)).git_credential).toBe(false);
        await testDb
            .insertInto('credentials')
            .values({ id: 'c1', label: 'bot', host: 'github', kind: 'pat', username: 'u', token_encrypted: 'enc', token_fingerprint: 'fp', scope: 'repo', expires_at: null })
            .execute();
        expect(done(await status(admin.cookie)).git_credential).toBe(true);
    });
});

describe('quick_workflow_id', () => {
    const quick = (id: string, projectId: string | null, created: string) =>
        testDb
            .insertInto('workflows')
            .values({ id, project_id: projectId, name: id, input_kind: 'item', marketplace_source_id: 'quick', created_at: created } as never)
            .execute();

    it('only from projects the caller can see, oldest first', async () => {
        await insertProject('p1', 'ATL');
        await insertProject('p2', 'OTH');
        await addMember('p1', member.id, 'member');
        await quick('hidden', 'p2', '2026-01-01T00:00:00Z');
        expect((await status(member.cookie)).quick_workflow_id).toBeNull();
        await quick('newer', 'p1', '2026-03-01T00:00:00Z');
        await quick('older', 'p1', '2026-02-01T00:00:00Z');
        await testDb.insertInto('workflows').values({ id: 'not-quick', project_id: 'p1', name: 'x', input_kind: 'item', created_at: '2025-01-01T00:00:00Z' } as never).execute();
        expect((await status(member.cookie)).quick_workflow_id).toBe('older');
        expect((await status(admin.cookie)).quick_workflow_id).toBe('hidden');
    });
});
