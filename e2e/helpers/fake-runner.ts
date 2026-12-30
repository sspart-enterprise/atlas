// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { randomBytes } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { RUNNER_PROTOCOL_VERSION, type IRunnerCapabilities, type RunnerToServer, type ServerToRunner } from '../../packages/shared/src/runner-protocol/index.js';
import { API } from './api.js';

// A runner without the runner package (Wave 11): registers by device code the
// way `atlas-runner configure` does, says hello over /api/runners/connect with
// the capabilities a spec gives it, answers `probe` with the current
// capabilities, and answers a `repo.op setupTest` job with scripted progress
// lines and a result. Heartbeats keep it online. No CLI, no git: anything else
// it is sent is answered with an error.

export function caps(over: Partial<IRunnerCapabilities> = {}): IRunnerCapabilities {
    return {
        claude: false,
        copilot: false,
        ollama: false,
        codex: false,
        gemini: false,
        opencode: false,
        gh: false,
        glab: false,
        git: true,
        versions: {},
        logged_in: { gh: null, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null },
        simulated: false,
        arch: 'x64',
        tools: {},
        env_keys: [],
        env_file: '',
        probed_at: new Date().toISOString(), git_identities: [],
        ...over,
    };
}

/** Register by device code and approve as the owner of `request`'s session; returns the runner token. */
export async function registerRunner(request: APIRequestContext, name: string): Promise<string> {
    const code = (await (await request.post(`${API}/api/runners/device-code`, { data: { name, hostname: `${name}-host`, os: 'linux' }, headers: { cookie: '' } })).json()) as {
        user_code: string;
        device_code: string;
    };
    const ok = await request.post(`${API}/api/runners/approve`, { data: { user_code: code.user_code, approve: true } });
    expect(ok.status(), await ok.text()).toBe(200);
    const answer = (await (await request.post(`${API}/api/runners/device-code/token`, { data: { device_code: code.device_code }, headers: { cookie: '' } })).json()) as {
        status: string;
        token: string;
    };
    expect(answer.status).toBe('approved');
    return answer.token;
}

interface SetupScript {
    progress: string[];
    result: { ok: boolean; exit_code: number | null; timed_out?: boolean };
}

export interface FakeRunner {
    runnerId: string;
    /** What the next `probe` answers. */
    capabilities: IRunnerCapabilities;
    /** What the next `setupTest` job streams and returns. */
    setupTest: SetupScript;
    /** Every job the server started, by type. */
    jobs: Array<{ job_type: string; payload: unknown }>;
    close(): Promise<void>;
}

export async function connectRunner(token: string, capabilities: IRunnerCapabilities, machine = { os: 'linux', hostname: 'e2e-box', workspace_path: '/tmp/e2e-runner' }): Promise<FakeRunner> {
    const ws = new WebSocket(`${API.replace('http', 'ws')}/api/runners/connect`, { headers: { Authorization: `Bearer ${token}` } } as unknown as string[]);
    const send = (m: RunnerToServer) => ws.send(JSON.stringify(m));
    let beat: ReturnType<typeof setInterval> | undefined;
    const runner: FakeRunner = {
        runnerId: '',
        capabilities,
        setupTest: { progress: [], result: { ok: true, exit_code: 0 } },
        jobs: [],
        close: async () => {
            clearInterval(beat);
            if (ws.readyState === WebSocket.CLOSED) return;
            const closed = new Promise<void>((r) => ws.addEventListener('close', () => r()));
            ws.close();
            await closed;
        },
    };
    const welcome = new Promise<void>((resolve, reject) => {
        ws.onmessage = (ev) => {
            const m = JSON.parse(String(ev.data)) as ServerToRunner;
            if (m.type === 'welcome') {
                runner.runnerId = m.runner_id;
                resolve();
            } else if (m.type === 'refused') reject(new Error(`runner refused: ${m.message}`));
            else if (m.type === 'probe') send({ type: 'capabilities', capabilities: { ...runner.capabilities, probed_at: new Date().toISOString(), git_identities: [] } });
            else if (m.type === 'job.start') {
                runner.jobs.push({ job_type: m.job_type, payload: m.payload });
                const p = m.payload as { op?: string };
                if (m.job_type === 'repo.op' && p.op === 'setupTest') {
                    const s = runner.setupTest;
                    if (s.progress.length) send({ type: 'job.event', job_id: m.job_id, stream: 'progress', lines: s.progress });
                    send({ type: 'job.result', job_id: m.job_id, ok: true, result: { kind: 'setup', ok: s.result.ok, output: '', exit_code: s.result.exit_code, timed_out: s.result.timed_out ?? false } });
                } else send({ type: 'job.result', job_id: m.job_id, ok: false, error: `the e2e fake runner does not run ${m.job_type}` });
            }
        };
        ws.onclose = () => reject(new Error('runner socket closed before welcome'));
    });
    ws.onopen = () =>
        send({
            type: 'hello',
            version: '0.2.0',
            protocol: RUNNER_PROTOCOL_VERSION,
            instance: randomBytes(4).toString('hex'),
            ...machine,
            capabilities,
            live_jobs: [],
            live_sessions: [],
        });
    await welcome;
    beat = setInterval(() => ws.readyState === WebSocket.OPEN && send({ type: 'heartbeat', live_jobs: [], live_sessions: [] }), 10_000);
    return runner;
}
