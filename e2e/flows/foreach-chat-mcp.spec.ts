// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createServer, type Server } from 'node:http';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { API, FAKE_LLM_PORT, apiGet } from '../helpers/api.js';
import { one } from '../helpers/db.js';
import { dropForeachProject, getRun, liveChildren, makeForeachProject, scratchDir, statusOf, waitRun, type ForeachProject } from '../helpers/foreach.js';

// ADR 0059's MCP tools through the Atlas Assistant (ADR 0050/0051), the way a
// person drives them: Chat against a fake OpenAI-compatible model (as
// chat.spec.ts) that answers each message with one `call_tool`. It builds a
// loop workflow with the steps builder (`on_fail: 'skip'`), then the project
// workflow with a `foreach` step, starts it, reads it with `children_status`,
// and runs `cancel_foreach_waiting` and `retry_foreach_failed`; the confirm
// tools wait for Approve. Project prefix FEC.

type Msg = { role: string; content?: unknown };
const text = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? '').join('') : '');

const PREFIX = 'FEC';
const NAMES = ['fec-a', 'fec-b', 'fec-c'];
let project: ForeachProject;
let allow = '';
let fake: Server;
/** Every tool result the model was handed, oldest first. */
const toolResults: string[] = [];
/** Ids the tools returned, for later tool calls. */
const ids: { loop?: string; parent?: string; run?: string } = {};

function parseJson(t: string): Record<string, unknown> {
    try {
        return JSON.parse(t) as Record<string, unknown>;
    } catch {
        return {};
    }
}

/** An approved confirm tool's answer comes back after Approve as an Atlas note (a user message), not as the tool message. */
const APPROVED = /^(?:\[Atlas\] )?The user approved \S+ \(approval [^)]+\)\. Result:\n/;

/** The fake model: each request word maps to one tool call; a tool result gets a short reply. */
function nextTurn(messages: Msg[]): { content?: string; tool?: { name: string; args: unknown } } {
    const last = messages.at(-1);
    const lastText = text(last?.content);
    // A confirm tool first answers that it waits for Approve; that is not its result.
    if (last?.role === 'tool' && lastText.startsWith('Waiting for the user to approve')) return { content: 'Approve it below to run it.' };
    if (last?.role === 'tool' || APPROVED.test(lastText)) {
        const body = lastText.replace(APPROVED, '');
        toolResults.push(body);
        const json = parseJson(body);
        if (typeof json['id'] === 'string' && json['input_kind'] === 'repo') ids.loop = json['id'];
        else if (typeof json['id'] === 'string' && json['input_kind'] === 'none') ids.parent = json['id'];
        if (typeof json['run_id'] === 'string') ids.run = json['run_id'];
        return { content: `Tool said: ${body.slice(0, 60)}` };
    }
    const said = text(last?.content);
    const call = (name: string, args: unknown) => ({ tool: { name: 'call_tool', args: { name, args } } });
    if (said.includes('build the loop'))
        return call('create_workflow', {
            name: 'FEC loop',
            project_id: project.id,
            input_kind: 'repo',
            push_code: false,
            raises_pr: false,
            steps: [
                { script: 'test -f MARK.md', label: 'applies', on_fail: 'skip' },
                { script: `test "$ATLAS_VAR_REPO_NAME" != fec-b || test -f '${allow}'`, label: 'gate' },
            ],
        });
    if (said.includes('build the batch'))
        return call('create_workflow', { name: 'FEC batch', project_id: project.id, input_kind: 'none', trigger: 'manual', push_code: false, raises_pr: false, steps: [{ foreach: ids.loop, max_parallel: 2 }] });
    if (said.includes('start it')) return call('start_workflow_run', { id: ids.parent });
    if (said.includes('which need me')) return call('get_workflow_run', { run_id: ids.run, children_status: 'needs_attention' });
    if (said.includes('which are pending')) return call('get_workflow_run', { run_id: ids.run, children_status: 'pending' });
    if (said.includes('cancel the waiting')) return call('cancel_foreach_waiting', { run_id: ids.run });
    if (said.includes('retry the failed')) return call('retry_foreach_failed', { run_id: ids.run });
    return { content: 'OK.' };
}

test.beforeAll(async ({ request }) => {
    project = await makeForeachProject(request, PREFIX, [
        { name: 'fec-a', files: { 'MARK.md': 'yes\n' } },
        { name: 'fec-b', files: { 'MARK.md': 'yes\n' } },
        { name: 'fec-c' },
    ]);
    allow = join(scratchDir(PREFIX), 'allow-b');
    rmSync(allow, { force: true });
    fake = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            if (!req.url?.endsWith('/chat/completions')) {
                res.writeHead(404).end();
                return;
            }
            const parsed = JSON.parse(body) as { messages: Msg[]; stream?: boolean };
            const turn = nextTurn(parsed.messages);
            const toolCalls = turn.tool ? [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: turn.tool.name, arguments: JSON.stringify(turn.tool.args) } }] : undefined;
            const finish = toolCalls ? 'tool_calls' : 'stop';
            if (parsed.stream) {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                const chunk = (delta: unknown, finish_reason: string | null) =>
                    res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
                if (turn.content) chunk({ role: 'assistant', content: turn.content }, null);
                if (toolCalls) chunk({ role: 'assistant', tool_calls: toolCalls }, null);
                chunk({}, finish);
                res.end('data: [DONE]\n\n');
                return;
            }
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
                JSON.stringify({
                    id: 'c',
                    object: 'chat.completion',
                    created: 0,
                    model: 'fake',
                    choices: [{ index: 0, message: { role: 'assistant', content: turn.content ?? '', ...(toolCalls ? { tool_calls: toolCalls } : {}) }, finish_reason: finish }],
                    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
                }),
            );
        });
    });
    await new Promise<void>((r) => fake.listen(FAKE_LLM_PORT, '127.0.0.1', () => r()));
    const put = await request.put(`${API}/api/admin/assistant`, { data: { provider: 'ollama', model: 'fake-model' } });
    expect(put.ok(), await put.text()).toBe(true);
    for (const c of await apiGet<Array<{ id: string }>>(request, '/api/chat/conversations')) await request.delete(`${API}/api/chat/conversations/${c.id}`);
});

test.afterAll(async ({ request }) => {
    for (const c of await apiGet<Array<{ id: string }>>(request, '/api/chat/conversations')) await request.delete(`${API}/api/chat/conversations/${c.id}`);
    await request.delete(`${API}/api/admin/assistant`);
    await new Promise<void>((r) => fake.close(() => r()));
    await dropForeachProject(request, PREFIX, NAMES);
});

/** Send one message and wait for the model's answer to the tool it called (approving it first when asked). */
async function say(page: Page, message: string, approve: boolean): Promise<string> {
    const before = toolResults.length;
    const box = page.getByRole('textbox', { name: 'Message' });
    await box.fill(message);
    await box.press('Enter');
    if (approve) {
        await expect(page.getByText('Waiting for you').last()).toBeVisible();
        await page.getByRole('button', { name: 'Approve' }).last().click();
    }
    await expect.poll(() => toolResults.length, { timeout: 30_000 }).toBe(before + 1);
    return toolResults.at(-1) ?? '';
}

test('Chat builds a For-each workflow with the MCP tools, runs it, filters its repos, cancels the waiting one and retries it', async ({ page, request }: { page: Page; request: APIRequestContext }) => {
    test.setTimeout(240_000);
    await goto(page, '/chat');
    await page.getByRole('button', { name: 'New chat' }).first().click();

    // The steps builder with 'skip': a repo that does not apply ends on a skipped End.
    await say(page, 'please build the loop', true);
    expect(ids.loop, toolResults.join('\n')).toBeTruthy();
    const loop = await apiGet<{ input_kind: string; graph: { nodes: Array<{ id: string; type: string; result?: string }>; edges: Array<{ source: string; target: string; kind: string }> } }>(request, `/api/workflows/${ids.loop}`);
    expect(loop.input_kind).toBe('repo');
    expect(loop.graph.nodes.find((n) => n.id === 'end-skipped')).toMatchObject({ type: 'end', result: 'skipped' });
    expect(loop.graph.edges).toContainEqual(expect.objectContaining({ source: 'step-1', target: 'end-skipped', kind: 'fail' }));

    await say(page, 'now build the batch over every repo', true);
    expect(ids.parent).toBeTruthy();
    const parentWf = await apiGet<{ graph: { nodes: Array<{ type: string; sub_workflow_id?: string; max_parallel?: number }> } }>(request, `/api/workflows/${ids.parent}`);
    expect(parentWf.graph.nodes.find((n) => n.type === 'foreach')).toMatchObject({ sub_workflow_id: ids.loop, max_parallel: 2 });

    await say(page, 'start it', false);
    expect(ids.run).toBeTruthy();
    const runId = ids.run ?? '';
    const parked = await waitRun(request, runId, (r) => r.status, 'waiting_for_owner');
    expect(liveChildren(parked)['fec-c']).toMatchObject({ status: 'completed', result: 'skipped' });
    expect(liveChildren(parked)['fec-a']).toMatchObject({ status: 'completed', result: null });

    // children_status keeps only the repos in that state.
    const needing = JSON.parse(await say(page, 'which need me?', false)) as { repo_children: Array<{ repo_name: string; status: string }> };
    expect(needing.repo_children.map((c) => [c.repo_name, c.status])).toEqual([['fec-b', 'waiting_for_owner']]);
    const pending = JSON.parse(await say(page, 'which are pending?', false)) as { repo_children: unknown[]; repo_pending: unknown[] };
    expect(pending).toMatchObject({ repo_children: [], repo_pending: [] });

    const cancelled = JSON.parse(await say(page, 'cancel the waiting ones', false)) as { cancelled: number };
    expect(cancelled).toEqual({ cancelled: 1 });
    await expect.poll(async () => liveChildren(await getRun(request, runId))['fec-b']?.status).toBe('cancelled');
    expect(Number(one(`SELECT count(*) FROM audit_log WHERE action = 'workflow.foreach_cancel_waiting' AND target_id = '${runId}'`))).toBe(1);

    writeFileSync(allow, '');
    const retried = JSON.parse(await say(page, 'retry the failed ones', false)) as { started: number };
    expect(retried).toEqual({ started: 1 });
    const done = await waitRun(request, runId, statusOf, 'completed');
    expect(done.vars).toMatchObject({ 'foreach.step_1.completed': '2', 'foreach.step_1.skipped': '1', 'foreach.step_1.failed': '0' });
    expect(Number(one(`SELECT count(*) FROM audit_log WHERE action = 'workflow.foreach_retry' AND target_id = '${runId}'`))).toBe(1);
});
