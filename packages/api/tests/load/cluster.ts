// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Bring-up for one load scenario: 1 or 2 real `main.ts` replicas behind a
// round-robin TCP front, an admin and a fan-out member seeded in-process,
// P projects with a `quick` workflow each, and R fake runners connected
// through the front.
//
// Safety: ports come from freePort() and pass assertNotDevPort; children are
// stopped only through their spawn handle; their PIDs go to `pids.json`.
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeDb } from '../../src/db/kysely-client.js';
import { hashPassword } from '../../src/services/passwords.js';
import { hashRunnerToken } from '../../src/services/runners.js';
import { SESSION_COOKIE } from '../../src/services/sessions.js';
import { createUser } from '../../src/services/users.js';
import { workflowsService } from '../../src/services/workflows.js';
import { insertAgent, insertProject } from '../_items.js';
import { testDb, truncateAll } from '../_pg-db.js';
import { assertNotDevPort, freePort, front, startReplicaProcess, until, type IFront, type IReplicaProcess } from '../runner-e2e/_replicas.js';
import { LoadRunner } from './fake-runner.js';
import type { ILoadParams } from './params.js';

export interface ICluster {
    replicas: IReplicaProcess[];
    /** `api_replicas.id` of each replica, by index (from its `/api/_perf/process`). */
    replicaIds: string[];
    front: IFront;
    adminCookie: string;
    adminId: string;
    memberCreds: { email: string; password: string };
    projects: Array<{ id: string; repoId: string; workflowId: string }>;
    runners: LoadRunner[];
    stop(): Promise<void>;
}

const MEMBER = { email: 'load-member@load.test', password: 'load member password 1' };

/** A user and a live session, written straight to the load DB (no /api/setup). */
async function seedUser(email: string, role: 'admin' | 'member', password: string | null): Promise<{ id: string; cookie: string }> {
    const user = await createUser({ email, display_name: role === 'admin' ? 'Load Admin' : 'Load Member', org_role: role, password_hash: password ? await hashPassword(password) : null }, testDb);
    const token = randomBytes(32).toString('base64url');
    await testDb
        .insertInto('sessions')
        .values({ id_hash: createHash('sha256').update(token).digest('hex'), user_id: user.id, expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString() })
        .execute();
    return { id: user.id, cookie: `${SESSION_COOKIE}=${token}` };
}

async function replicaIdOf(r: IReplicaProcess, cookie: string): Promise<string> {
    const res = await fetch(`${r.url}/api/_perf/process`, { headers: { cookie } });
    if (res.status !== 200) throw new Error(`GET ${r.url}/api/_perf/process → ${res.status}`);
    return ((await res.json()) as { replica_id: string }).replica_id;
}

export async function startCluster(p: ILoadParams, count: 1 | 2, runDir: string): Promise<ICluster> {
    const replicas: IReplicaProcess[] = [];
    const runners: LoadRunner[] = [];
    let lb: IFront | null = null;
    let stopped: Promise<void> | null = null;
    const stop = (): Promise<void> =>
        (stopped ??= (async () => {
            await Promise.all(runners.map((r) => r.close()));
            // Every replica drains at once; each falls back to SIGKILL (by its handle) after 30 s.
            await Promise.all(replicas.map((r) => r.stop()));
            await lb?.close();
            process.off('SIGINT', onSignal);
            process.off('SIGTERM', onSignal);
        })());
    // Ctrl-C or a kill of the harness: stop the children through their handles, then exit.
    const onSignal = (sig: NodeJS.Signals): void => {
        void stop().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143));
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);

    try {
        await truncateAll();
        const admin = await seedUser('load-admin@load.test', 'admin', null);
        await seedUser(MEMBER.email, 'member', MEMBER.password);

        const ports: number[] = [];
        for (let i = 0; i < count; i++) ports.push(assertNotDevPort(await freePort()));
        lb = await front(ports, { roundRobin: true });
        // In sequence: the boot lock serialises them anyway.
        for (const port of ports) {
            replicas.push(
                await startReplicaProcess({
                    port,
                    publicUrl: lb.url,
                    env: { ATLAS_EXECUTION: 'runner', ATLAS_LOG_LEVEL: 'warn', ATLAS_AI_ENABLED: 'false', DATABASE_URL: p.dbUrl },
                }),
            );
            writeFileSync(join(runDir, 'pids.json'), JSON.stringify({ harness: process.pid, replicas: replicas.map((r) => r.pid) }, null, 2));
        }
        const replicaIds = await Promise.all(replicas.map((r) => replicaIdOf(r, admin.cookie)));

        // P projects, ≤ 10 Tasks in flight each: the repo's max_concurrent_tasks and the workflow's
        // max_parallel_runs (default 1, which would serialise each project) both at their ceiling of 10.
        const P = Math.ceil((p.tasks + p.burst) / 10);
        for (const id of workflowsService.templateAgentIds('quick')) await insertAgent({ id, status: 'active' });
        const projects: ICluster['projects'] = [];
        for (let i = 0; i < P; i++) {
            // The prefix must be three capitals (projects_issue_key_prefix_check): LAA, LAB, …
            const id = await insertProject(`load-${i}`, `L${String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26))}`, { git_path: `/srv/load-${i}`, git_url: `https://github.com/load/r${i}.git` });
            // insertProject gives the one repo the project's id.
            await testDb.updateTable('project_repos').set({ max_concurrent_tasks: 10 }).where('id', '=', id).execute();
            const wf = await workflowsService.createFromTemplate('quick', id);
            const graph = { ...wf.graph, nodes: wf.graph.nodes.map((n) => (n.id === 'check-tests' ? { ...n, command: 'node --test' } : n)) };
            await testDb
                .updateTable('workflows')
                .set({ graph: JSON.stringify(graph), raises_pr: false, push_code: true, status: 'active', trigger: 'item_ready', max_parallel_runs: 10 })
                .where('id', '=', wf.id)
                .execute();
            projects.push({ id, repoId: id, workflowId: wf.id });
        }
        // createFromTemplate went through src/db: close that pool so the harness holds no `atlas-api` connection.
        await closeDb();

        // R runners, 2 jobs each (the column default, migration 003), connected through the front.
        const R = Math.ceil((p.tasks + p.burst) / 2);
        const tokens: string[] = [];
        for (let i = 0; i < R; i++) {
            const token = `atrn_${randomBytes(24).toString('hex')}`;
            tokens.push(token);
            await testDb.insertInto('runners').values({ id: `load-runner-${i}`, user_id: admin.id, name: `load-${i}`, token_hash: hashRunnerToken(token), max_parallel_jobs: 2 }).execute();
        }
        for (let i = 0; i < R; i++) {
            const r = new LoadRunner({ url: lb.url, token: tokens[i] as string, name: `load-${i}`, agentMs: p.agentMs, lines: p.lines, jobMs: p.jobMs });
            runners.push(r);
            await r.connect();
        }
        await until(
            'every load runner online',
            async () => (await testDb.selectFrom('runners').select('id').where('status', '=', 'online').execute()).length === R,
            120_000,
        );

        return { replicas, replicaIds, front: lb, adminCookie: admin.cookie, adminId: admin.id, memberCreds: MEMBER, projects, runners, stop };
    } catch (err) {
        await stop();
        throw err;
    }
}
