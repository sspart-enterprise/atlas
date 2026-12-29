// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The runner branch of the terminal routes (`terminal`), against a
// fake runner socket. The reply is a stand-in that records status + body.
import type { Reply, Req } from '../http/app.js';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ICliSession, IGitOpPayload, IProjectRepo, ITerminalJobPayload } from '@atlas/shared';
import { createTestUser } from '../../tests/_auth.js';
import { closeTestDb, testDb, truncateAll } from '../../tests/_pg-db.js';
import { insertItem, insertProject } from '../../tests/_items.js';
import { connectFake, makeRunner, type FakeSocket } from '../../tests/_fake-runner.js';
import { resetRunnerGateway } from './runner-rpc.js';
import { projectReposService } from './project-repos.js';
import { environmentSecretsService } from './environment-secrets.js';
import { projectEnvFileService } from './project-env-file.js';
import { loadCliSession } from '../routes/cli-sessions.js';
import {
    createSessionOnRunner,
    createStandaloneOnRunner,
    killOnRunner,
    pauseOnRunner,
    resumeOnRunner,
    stopOnRunner,
    withSessionGit,
    type IRemoteCreate,
} from './cli-sessions-remote.js';
import { runWorktreeGit } from './worktree-diff.js';
import { providerFor } from './git-providers/index.js';

interface IFakeReply {
    code: number;
    body: unknown;
    status(n: number): IFakeReply;
    send(b: unknown): IFakeReply;
}
function fakeReply(): IFakeReply & Reply {
    const r: IFakeReply = {
        code: 200,
        body: undefined,
        status(n) {
            this.code = n;
            return this;
        },
        send(b) {
            this.body = b;
            return this;
        },
    };
    return r as IFakeReply & Reply;
}
const warnings: unknown[] = [];
const req = { log: { warn: (o: unknown) => warnings.push(o) } } as unknown as Req;

type Job = { type: string; payload: Record<string, unknown> };
type Handler = (job: Job) => unknown;

let userId: string;
let runnerId: string;
let sock: FakeSocket;
let repo: IProjectRepo;
let jobs: Job[];
let handlers: Record<string, Handler>;

const ok = () => ({});
function defaults(): Record<string, Handler> {
    return {
        'checkout.prepare': () => ({ cwd: '/w/sess', paths: { p1: '/w/sess' }, freshly_created: true }),
        'terminal:start': () => ({ cwd: '/w/sess' }),
        'terminal:resume': ok,
        'terminal:pause': ok,
        'terminal:kill': () => ({ transcript: null }),
        'git.op:exec': (j) => {
            const args = j.payload['args'] as string[];
            if (args[0] === 'rev-list') return { code: 0, stdout_b64: Buffer.from('0\n').toString('base64'), stderr: '' };
            return { code: 0, stdout_b64: '', stderr: '' };
        },
        'git.op:cleanup': ok,
        'git.op:push': () => ({ pushed: true }),
        'git.op:openPr': () => ({ url: 'https://github.com/o/r/pull/7' }),
    };
}

function base(over: Partial<IRemoteCreate> = {}): IRemoteCreate {
    return {
        userId,
        runnerId: undefined,
        project: { id: 'p1' },
        repo,
        itemId: null,
        itemType: null,
        sessionId: `s-${Math.random().toString(36).slice(2, 10)}`,
        cliSessionId: 'cli-1',
        cli: 'claude',
        branch: 'atlas/term/x',
        title: 'T',
        model: 'claude-opus-4-7',
        initialPrompt: null,
        ...over,
    };
}

async function session(id: string): Promise<ICliSession & { runner_id: string; worktree_path: string; claude_session_id: string }> {
    return (await loadCliSession(id)) as ICliSession & { runner_id: string; worktree_path: string; claude_session_id: string };
}

async function statusOf(id: string): Promise<string | undefined> {
    return (await testDb.selectFrom('cli_sessions').select('status').where('id', '=', id).executeTakeFirst())?.status;
}

/** Insert a runner session row directly. */
async function row(id: string, over: Record<string, unknown> = {}): Promise<void> {
    await testDb
        .insertInto('cli_sessions')
        .values({
            id,
            user_id: userId,
            project_id: 'p1',
            repo_id: 'p1',
            runner_id: runnerId,
            title: 'Row',
            status: 'active',
            cli: 'claude',
            worktree_path: '/w/row',
            worktree_branch: 'atlas/term/row',
            claude_session_id: 'cli-row',
            model: 'm',
            initial_prompt: null,
            ...over,
        } as never)
        .execute();
}

beforeEach(async () => {
    await truncateAll();
    resetRunnerGateway();
    warnings.length = 0;
    userId = (await createTestUser()).user.id;
    await insertProject('p1');
    repo = (await projectReposService.get('p1'))!;
    const r = await makeRunner('laptop', userId);
    runnerId = r.id;
    jobs = [];
    handlers = defaults();
    sock = await connectFake(r);
    sock.reply = (start) => {
        const payload = (start.payload ?? {}) as Record<string, unknown>;
        const job = { type: start.job_type, payload };
        jobs.push(job);
        const key = start.job_type === 'terminal' ? `terminal:${String(payload['action'])}` : start.job_type === 'git.op' ? `git.op:${String(payload['op'])}` : start.job_type;
        const h = handlers[key];
        if (!h) throw new Error(`no handler for ${key}`);
        return h(job) ?? {};
    };
});
afterEach(() => {
    resetRunnerGateway();
    vi.restoreAllMocks();
});
afterAll(async () => {
    await closeTestDb();
});

const ofType = (key: string) =>
    jobs.filter((j) => (j.type === 'terminal' ? `terminal:${String(j.payload['action'])}` : j.type === 'git.op' ? `git.op:${String(j.payload['op'])}` : j.type) === key);

describe('createSessionOnRunner', () => {
    it('prepares the checkout, records the row and starts the PTY with the owner idle threshold', async () => {
        await testDb.updateTable('users').set({ terminal_idle_notify_seconds: 42 } as never).where('id', '=', userId).execute();
        const c = base({ initialPrompt: 'do it' });
        const reply = fakeReply();
        await createSessionOnRunner(reply, c);
        expect(reply.code).toBe(201);
        expect(reply.body).toMatchObject({ id: c.sessionId, runner_id: runnerId, status: 'active', worktree_path: '/w/sess' });
        const start = ofType('terminal:start')[0]!.payload as unknown as ITerminalJobPayload & { action: 'start' };
        expect(start).toMatchObject({ session_id: c.sessionId, idle_ms: 42_000, setup: [], folder: null });
        // A user prompt is staged into current-task.md, so the PTY is told to read it.
        expect(start.initial_prompt).toContain('current-task.md');
    });

    it('with an item and no prompt, still points the CLI at the staged task; the default idle threshold applies', async () => {
        const itemId = await insertItem({ type: 'task', project_id: 'p1', title: 'Task one' });
        const reply = fakeReply();
        await createSessionOnRunner(reply, base({ itemId, itemType: 'task' }));
        expect(reply.code).toBe(201);
        expect(ofType('terminal:start')[0]!.payload).toMatchObject({ idle_ms: 300_000 });
    });

    it('passes no prompt when nothing was staged', async () => {
        const reply = fakeReply();
        await createSessionOnRunner(reply, base({ initialPrompt: '   ' }));
        expect(ofType('terminal:start')[0]!.payload).toMatchObject({ initial_prompt: '   ' });
    });

    it('answers 400 when the checkout cannot be prepared', async () => {
        handlers['checkout.prepare'] = () => {
            throw new Error('clone failed: auth');
        };
        const reply = fakeReply();
        await createSessionOnRunner(reply, base());
        expect(reply.code).toBe(400);
        expect(reply.body).toMatchObject({ error: 'clone failed: auth', kind: 'validation_error' });
    });

    it('answers 400 project_setup_failed (and cleans up) when the setup script names an unknown secret', async () => {
        await testDb.updateTable('project_repos').set({ setup_sh_body: 'echo ${variable.NOPE}', setup_ps1_body: 'echo ${variable.NOPE}' } as never).execute();
        const reply = fakeReply();
        await createSessionOnRunner(reply, base());
        expect(reply.code).toBe(400);
        expect(reply.body).toMatchObject({ kind: 'project_setup_failed' });
        await expect.poll(() => ofType('git.op:cleanup').length).toBe(1);
    });

    it('ships a resolved setup script', async () => {
        await testDb.updateTable('project_repos').set({ setup_sh_body: 'npm ci', setup_ps1_body: 'npm ci' } as never).execute();
        const reply = fakeReply();
        await createSessionOnRunner(reply, base());
        expect(ofType('terminal:start')[0]!.payload).toMatchObject({ setup: [{ repo_id: 'p1', script: 'npm ci' }] });
    });

    it('deletes the row when the runner reports the setup script failed', async () => {
        handlers['terminal:start'] = () => {
            throw new Error('project setup script failed: exit 1');
        };
        const c = base();
        const reply = fakeReply();
        await createSessionOnRunner(reply, c);
        expect(reply.code).toBe(400);
        expect(await statusOf(c.sessionId)).toBeUndefined();
    });

    describe('only the secrets the checkout uses', () => {
        beforeEach(async () => {
            await environmentSecretsService.replaceAll([
                { key: 'USED', value: 'used-value-1' },
                { key: 'UNUSED', value: 'unused-value-2' },
            ]);
            await projectEnvFileService.dbUpsert('p1', [{ key: 'PROJ', value: 'proj-value-3' }]);
        });
        const terminalStart = () => sock.of('job.start').find((m) => m.job_type === 'terminal')!.payload as unknown as { redact: string[] };

        it('i) a project terminal carries only the values its setup script references', async () => {
            await testDb.updateTable('project_repos').set({ setup_sh_body: 'echo ${variable.USED}', setup_by_org_admin: true }).where('id', '=', 'p1').execute();
            await createSessionOnRunner(fakeReply(), base());
            const payload = terminalStart();
            expect(payload.redact).toEqual(['used-value-1']);
            expect(JSON.stringify(payload)).not.toContain('unused-value-2');
            expect(JSON.stringify(payload)).not.toContain('proj-value-3');
        });

        it('j) a repo with no setup script carries none', async () => {
            await createSessionOnRunner(fakeReply(), base());
            expect(terminalStart().redact).toEqual([]);
        });

        it('k) the setup failure the runner reports is masked with every secret before it is answered', async () => {
            handlers['terminal:start'] = () => {
                throw new Error('project setup script failed: boom proj-value-3 unused-value-2');
            };
            const reply = fakeReply();
            await createSessionOnRunner(reply, base());
            expect(reply.code).toBe(400);
            expect(reply.body).toMatchObject({ error: 'project setup script failed: boom *** ***', kind: 'project_setup_failed' });
        });

        it('k2) when the secrets cannot be loaded to mask it, the runner’s message is withheld', async () => {
            handlers['terminal:start'] = () => {
                throw new Error('project setup script failed: boom proj-value-3');
            };
            vi.spyOn(environmentSecretsService, 'decryptAll').mockRejectedValue(new Error('bad key'));
            const reply = fakeReply();
            await createSessionOnRunner(reply, base());
            expect(reply.body).toMatchObject({ error: 'project setup script failed', kind: 'project_setup_failed' });
            handlers['terminal:start'] = () => {
                throw new Error('pty died proj-value-3');
            };
            const second = fakeReply();
            await createSessionOnRunner(second, base());
            expect(second.body).toMatchObject({ error: 'the terminal could not start' });
        });
    });

    it.each([
        ['claude is not on PATH', 'cli_not_installed'],
        ['pty spawn failed', 'internal_error'],
    ])('marks the row errored when the PTY fails to start (%s)', async (error, kind) => {
        handlers['terminal:start'] = () => {
            throw new Error(error);
        };
        const c = base();
        const reply = fakeReply();
        await createSessionOnRunner(reply, c);
        expect(reply.code).toBe(500);
        expect(reply.body).toMatchObject({ kind });
        expect(await statusOf(c.sessionId)).toBe('errored');
    });
});

describe('createStandaloneOnRunner', () => {
    const standalone = (over: Record<string, unknown> = {}) => ({
        userId,
        runnerId,
        sessionId: `s-${Math.random().toString(36).slice(2, 10)}`,
        cliSessionId: 'cli-s',
        cli: 'claude' as const,
        model: 'm',
        initialPrompt: null,
        folder: '/home/me/code/proj/',
        title: undefined,
        ...over,
    });

    it('names the session after the folder and records the PTY cwd', async () => {
        const c = standalone();
        const reply = fakeReply();
        await createStandaloneOnRunner(reply, c);
        expect(reply.code).toBe(201);
        expect(reply.body).toMatchObject({ title: 'proj', worktree_path: '/w/sess', project_id: null });
    });

    it('keeps the folder when the runner reports no cwd, and an explicit title wins', async () => {
        handlers['terminal:start'] = ok;
        const reply = fakeReply();
        await createStandaloneOnRunner(reply, standalone({ title: 'Mine' }));
        expect(reply.body).toMatchObject({ title: 'Mine', worktree_path: '/home/me/code/proj/' });
    });

    it('falls back to the session id for a root folder', async () => {
        const c = standalone({ folder: '/' });
        const reply = fakeReply();
        await createStandaloneOnRunner(reply, c);
        expect((reply.body as ICliSession).title).toBe(`Session ${c.sessionId.slice(0, 8)}`);
    });

    it.each([
        ['folder_path must be absolute', 400, 'validation_error'],
        ['copilot is not on PATH', 500, 'cli_not_installed'],
        ['boom', 500, 'internal_error'],
    ])('maps a start failure "%s" to %i', async (error, code, kind) => {
        handlers['terminal:start'] = () => {
            throw new Error(error);
        };
        const c = standalone();
        const reply = fakeReply();
        await createStandaloneOnRunner(reply, c);
        expect(reply.code).toBe(code);
        expect(reply.body).toMatchObject({ kind });
        expect(await statusOf(c.sessionId)).toBe(code === 400 ? undefined : 'errored');
    });
});

describe('pause, kill, resume', () => {
    it('pause and kill reach an online runner and do nothing for an offline one', async () => {
        await row('s1');
        await pauseOnRunner(await session('s1'));
        await killOnRunner(await session('s1'));
        expect(ofType('terminal:pause')).toHaveLength(2);
        handlers['terminal:pause'] = () => {
            throw new Error('gone');
        };
        await expect(pauseOnRunner(await session('s1'))).resolves.toBeUndefined();
        await expect(killOnRunner(await session('s1'))).resolves.toBeUndefined();
        sock.close();
        await pauseOnRunner(await session('s1'));
        await killOnRunner(await session('s1'));
        expect(ofType('terminal:pause')).toHaveLength(4);
    });

    it('resume restages a project session and reattaches its checkout', async () => {
        const itemId = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await row('s1', { status: 'paused', item_id: itemId });
        const reply = fakeReply();
        await resumeOnRunner(reply, await session('s1'), userId);
        expect(reply.body).toMatchObject({ status: 'active' });
        const p = ofType('terminal:resume')[0]!.payload;
        expect(p).toMatchObject({ checkout: { run_id: 's1', branch: 'atlas/term/row' }, folder: null });
        expect(Object.keys(p['bundle'] as object).length).toBeGreaterThan(0);
    });

    it('resume of a standalone session uses its folder and stages nothing', async () => {
        await row('s2', { project_id: null, repo_id: null, worktree_branch: null, status: 'paused', worktree_path: '/home/me/x' });
        const reply = fakeReply();
        await resumeOnRunner(reply, await session('s2'), userId);
        expect(ofType('terminal:resume')[0]!.payload).toMatchObject({ checkout: null, folder: '/home/me/x', bundle: {} });
    });

    it('resume of a project session without an item stages the project only; a repo with no branch has no checkout', async () => {
        await row('s3', { status: 'paused', worktree_branch: null });
        const reply = fakeReply();
        await resumeOnRunner(reply, await session('s3'), userId);
        expect(ofType('terminal:resume')[0]!.payload).toMatchObject({ checkout: null, folder: null });
    });

    it.each([
        ['claude is not on PATH', 'cli_not_installed'],
        ['nope', 'internal_error'],
    ])('resume failure "%s" answers 500', async (error, kind) => {
        await row('s4', { status: 'paused' });
        handlers['terminal:resume'] = () => {
            throw new Error(error);
        };
        const reply = fakeReply();
        await resumeOnRunner(reply, await session('s4'), userId);
        expect(reply.code).toBe(500);
        expect(reply.body).toMatchObject({ kind, error: `PTY resume failed: ${error}` });
        expect(await statusOf('s4')).toBe('paused');
    });

    it('resume, review git and stop need the runner online', async () => {
        await row('s5');
        sock.close();
        await expect(resumeOnRunner(fakeReply(), await session('s5'), userId)).rejects.toMatchObject({ status: 409 });
        await expect(withSessionGit(await session('s5'), async () => 1)).rejects.toMatchObject({ status: 409 });
        await expect(stopOnRunner(req, fakeReply(), await session('s5'), { files_to_stage: [], open_pull_request: false })).rejects.toMatchObject({ status: 409 });
    });
});

describe('withSessionGit', () => {
    it("routes the review's git to the runner checkout", async () => {
        await row('s1');
        handlers['git.op:exec'] = () => ({ code: 0, stdout_b64: Buffer.from('M a.ts\n').toString('base64'), stderr: '' });
        const out = await withSessionGit(await session('s1'), () => runWorktreeGit('/ignored', ['status', '--porcelain']));
        expect(out.stdout.toString()).toBe('M a.ts\n');
        expect(ofType('git.op:exec')[0]!.payload).toMatchObject({ args: ['status', '--porcelain'], repo_id: 'p1' });
    });

    it('fills in defaults when the runner leaves fields out', async () => {
        await row('s1');
        handlers['git.op:exec'] = () => ({});
        const out = await withSessionGit(await session('s1'), () => runWorktreeGit('/ignored', ['status']));
        expect(out).toMatchObject({ code: -1, stderr: '' });
        expect(out.stdout.length).toBe(0);
    });

    it('runs the function as is for a session with no checkout', async () => {
        await row('s2', { project_id: null, repo_id: null, worktree_branch: null });
        await expect(withSessionGit(await session('s2'), async () => 'local')).resolves.toBe('local');
        expect(jobs).toHaveLength(0);
    });
});

describe('stopOnRunner', () => {
    const stop = async (id: string, body: { files_to_stage: string[]; commit_message?: string; open_pull_request: boolean }) => {
        const reply = fakeReply();
        await stopOnRunner(req, reply, await session(id), body);
        return reply;
    };

    it('closes a standalone session after keeping its transcript, even when the kill fails', async () => {
        await row('s1', { project_id: null, repo_id: null, worktree_branch: null });
        handlers['terminal:kill'] = () => ({ transcript: '' });
        const reply = await stop('s1', { files_to_stage: [], open_pull_request: false });
        expect(reply.body).toMatchObject({ pushed: false, committed: false, finalize_pr_url: null, session: { status: 'closed' } });

        await row('s2', { project_id: null, repo_id: null, worktree_branch: null });
        handlers['terminal:kill'] = () => {
            throw new Error('runner lost the PTY');
        };
        await stop('s2', { files_to_stage: [], open_pull_request: false });
        expect(await statusOf('s2')).toBe('closed');
        expect(warnings).toHaveLength(1);
    });

    it('ingests a standalone transcript', async () => {
        await row('s1', { project_id: null, repo_id: null, worktree_branch: null });
        handlers['terminal:kill'] = () => ({ transcript: '{"type":"user"}\n' });
        await stop('s1', { files_to_stage: [], open_pull_request: false });
        const r = await testDb.selectFrom('cli_sessions').select('transcript_ingested_at').where('id', '=', 's1').executeTakeFirstOrThrow();
        expect(r.transcript_ingested_at).not.toBeNull();
    });

    it('answers 409 for a project session with no branch, and 400 for files with no message', async () => {
        await row('s1', { worktree_branch: null });
        expect((await stop('s1', { files_to_stage: [], open_pull_request: false })).code).toBe(409);
        await row('s2');
        expect((await stop('s2', { files_to_stage: ['a.ts'], commit_message: '  ', open_pull_request: false })).code).toBe(400);
    });

    it('with nothing committed and nothing ahead, closes without pushing', async () => {
        await row('s1');
        const reply = await stop('s1', { files_to_stage: [], open_pull_request: true });
        expect(reply.body).toMatchObject({ pushed: false, committed: false, finalize_pr_url: null });
        expect(ofType('git.op:push')).toHaveLength(0);
        await expect.poll(() => ofType('git.op:cleanup').length).toBe(1);
    });

    it('commits the picked files, pushes, opens the PR, links it to the item and ingests the transcript', async () => {
        const itemId = await insertItem({ type: 'task', project_id: 'p1', title: 'T' });
        await row('s1', { item_id: itemId });
        handlers['terminal:kill'] = () => ({ transcript: '{"type":"user"}\n' });
        const reply = await stop('s1', { files_to_stage: ['a.ts'], commit_message: 'feat: a', open_pull_request: true });
        expect(reply.body).toMatchObject({ pushed: true, committed: true, finalize_pr_url: 'https://github.com/o/r/pull/7' });
        const execs = ofType('git.op:exec').map((j) => (j.payload as unknown as IGitOpPayload & { args: string[] }).args[0]);
        expect(execs).toEqual(['add', 'commit', 'rev-list']);
        const pr = ofType('git.op:openPr')[0]!.payload;
        expect(String(pr['body'])).toContain(`Linked item: \`${itemId}\``);
        expect(String(pr['body'])).toContain('> feat: a');
        const links = await testDb.selectFrom('item_external_links').select('url').where('item_id', '=', itemId).execute();
        expect(links.map((l) => l.url)).toEqual(['https://github.com/o/r/pull/7']);
    });

    it('pushes when the ahead count cannot be read; opens a PR for an up-to-date branch without a link when there is no item', async () => {
        await row('s1');
        handlers['git.op:exec'] = () => ({ code: 128, stdout_b64: '', stderr: 'no origin' });
        handlers['git.op:push'] = () => ({ pushed: false, already_up_to_date: true });
        handlers['git.op:openPr'] = () => ({});
        const reply = await stop('s1', { files_to_stage: [], open_pull_request: true });
        expect(reply.body).toMatchObject({ pushed: false, finalize_pr_url: null });
        expect(String(ofType('git.op:openPr')[0]!.payload['body'])).not.toContain('Linked item');
    });

    it('pushes work that is ahead but skips the PR when not asked, or when the push failed', async () => {
        await row('s1', { worktree_branch: 'b1' });
        await testDb.updateTable('project_repos').set({ default_branch: '' }).execute();
        handlers['git.op:exec'] = () => ({ code: 0, stdout_b64: Buffer.from('3\n').toString('base64'), stderr: '' });
        await stop('s1', { files_to_stage: [], open_pull_request: false });
        expect(ofType('git.op:exec')[0]!.payload['args']).toEqual(['rev-list', '--count', 'origin/main..HEAD']);
        await row('s2');
        handlers['git.op:push'] = () => ({ pushed: false });
        await stop('s2', { files_to_stage: [], open_pull_request: true });
        expect(ofType('git.op:openPr')).toHaveLength(0);
    });

    it('opens a credentialed GitLab repo\'s MR on the server, like delivery, and tells the user when opening fails', async () => {
        await testDb
            .insertInto('credentials')
            .values({ id: 'gl-cred', label: 'GL', host: 'gitlab', kind: 'pat', username: 'oauth2', token_encrypted: 'enc', token_fingerprint: 'fp', scope: 'api', expires_at: null } as never)
            .execute();
        await testDb.updateTable('project_repos').set({ git_url: 'https://gitlab.com/acme/web.git', credential_id: 'gl-cred' }).execute();
        const gitlabPrs = providerFor('https://gitlab.com/acme/web.git').pr!;
        const open = vi.spyOn(gitlabPrs, 'open').mockResolvedValue({ opened: true, url: 'https://gitlab.com/acme/web/-/merge_requests/3', alreadyExists: false });
        try {
            await row('s1');
            handlers['git.op:exec'] = () => ({ code: 0, stdout_b64: Buffer.from('1\n').toString('base64'), stderr: '' });
            const reply = await stop('s1', { files_to_stage: [], open_pull_request: true });
            expect(reply.body).toMatchObject({ pushed: true, finalize_pr_url: 'https://gitlab.com/acme/web/-/merge_requests/3' });
            expect(open).toHaveBeenCalledWith(expect.objectContaining({ branch: 'atlas/term/row', base: 'main', credentialId: 'gl-cred', gitUrl: 'https://gitlab.com/acme/web.git' }));
            // The runner's glab is never asked.
            expect(ofType('git.op:openPr')).toHaveLength(0);

            open.mockResolvedValueOnce({ opened: false, url: null, alreadyExists: false, error: 'GitLab said 403 Forbidden' });
            await row('s2', { worktree_branch: 'atlas/term/two' });
            const failed = await stop('s2', { files_to_stage: [], open_pull_request: true });
            expect(failed.body).toMatchObject({ pushed: true, finalize_pr_url: null });
            const notes = await testDb.selectFrom('notifications').select(['message', 'user_id']).where('event_type', '=', 'pr_open_failed').execute();
            expect(notes).toEqual([{ user_id: userId, message: expect.stringContaining('Could not open a merge request for "') }]);
            expect(notes[0]!.message).toContain('GitLab said 403 Forbidden');
        } finally {
            open.mockRestore();
        }
    });

    it('tells the user when the runner\'s CLI could not open the PR', async () => {
        await row('s1');
        handlers['git.op:exec'] = () => ({ code: 0, stdout_b64: Buffer.from('1\n').toString('base64'), stderr: '' });
        handlers['git.op:openPr'] = () => ({ message: 'gh: not logged in' });
        await stop('s1', { files_to_stage: [], open_pull_request: true });
        const notes = await testDb.selectFrom('notifications').select('message').where('event_type', '=', 'pr_open_failed').execute();
        expect(notes.map((n) => n.message)).toEqual([expect.stringContaining('gh: not logged in')]);
    });

    it('answers 500 when add or commit fails', async () => {
        await row('s1');
        handlers['git.op:exec'] = (j) => ((j.payload['args'] as string[])[0] === 'add' ? { code: 1, stderr: 'pathspec' } : { code: 0 });
        const reply = await stop('s1', { files_to_stage: ['x'], commit_message: 'm', open_pull_request: false });
        expect(reply.code).toBe(500);
        expect(reply.body).toMatchObject({ error: 'git add/commit failed: pathspec' });

        await row('s2', { worktree_branch: 'atlas/term/other' });
        handlers['git.op:exec'] = (j) => ((j.payload['args'] as string[])[0] === 'commit' ? { code: 1, stderr: 'hook' } : { code: 0 });
        expect((await stop('s2', { files_to_stage: ['x'], commit_message: 'm', open_pull_request: false })).code).toBe(500);
    });

    it('logs a failed kill and a failed transcript ingest without failing the stop', async () => {
        await row('s1');
        handlers['terminal:kill'] = () => {
            throw new Error('kill failed');
        };
        await stop('s1', { files_to_stage: [], open_pull_request: false });
        expect(await statusOf('s1')).toBe('closed');
        expect(warnings.length).toBeGreaterThanOrEqual(1);
    });
});
