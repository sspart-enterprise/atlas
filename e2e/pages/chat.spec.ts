// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createServer, type Server } from 'node:http';
import { test, expect } from '@playwright/test';
import { goto } from '../helpers/nav.js';
import { FAKE_LLM_PORT, apiGet } from '../helpers/api.js';

// ADR 0050 — the Chat page end to end against a fake model. The assistant runs
// as provider `ollama`, which global-setup points (ATLAS_OLLAMA_BASE_URL) at
// this OpenAI-compatible fake, so the real LangGraph loop, tools, SSE stream
// and approval flow run with no network and no key.

type Msg = { role: string; content?: unknown };

const text = (c: unknown): string =>
    typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? '').join('') : '';

let projectId = '';
let fake: Server;

/** What the fake model says next, from the conversation so far. */
function nextTurn(messages: Msg[]): { content?: string; tool?: { name: string; args: unknown } } {
    const last = messages.at(-1);
    if (last?.role === 'tool') return { content: 'Approve it below to run it.' };
    // ADR 0052 — an attached image arrives as an image_url block.
    if (Array.isArray(last?.content) && last.content.some((p: { type?: string }) => p.type === 'image_url')) return { content: 'I see your screenshot.' };
    const said = text(last?.content);
    if (said.includes('rejected')) return { content: 'OK, I did not run it.' };
    if (said.includes('run ls')) return { tool: { name: 'call_tool', args: { name: 'run_script', args: { project_id: projectId, command: 'ls -la' } } } };
    return { content: 'Hello from the fake model.' };
}

test.beforeAll(async ({ request }) => {
    const projects = await apiGet<Array<{ id: string }>>(request, '/api/projects');
    projectId = projects[0]?.id ?? '';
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
            const toolCalls = turn.tool
                ? [{ index: 0, id: 'call_1', type: 'function', function: { name: turn.tool.name, arguments: JSON.stringify(turn.tool.args) } }]
                : undefined;
            const finish = toolCalls ? 'tool_calls' : 'stop';
            if (parsed.stream) {
                res.writeHead(200, { 'content-type': 'text/event-stream' });
                const chunk = (delta: unknown, finish_reason: string | null) =>
                    res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
                if (turn.content) for (const word of turn.content.split(/(?<= )/)) chunk({ role: 'assistant', content: word }, null);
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
    const put = await request.put('/api/admin/assistant', { data: { provider: 'ollama', model: 'fake-model' } });
    expect(put.ok(), await put.text()).toBe(true);
});

// Each test starts with no chats, so a repeat sees only its own.
test.beforeEach(async ({ request }) => {
    for (const c of await apiGet<Array<{ id: string }>>(request, '/api/chat/conversations')) await request.delete(`/api/chat/conversations/${c.id}`);
});

test.afterAll(async ({ request }) => {
    await request.delete('/api/admin/assistant');
    await new Promise<void>((r) => fake.close(() => r()));
});

test.describe('/chat — the Atlas Assistant', () => {
    test('a message gets a streamed reply in a new chat', async ({ page }) => {
        await goto(page, '/chat');
        await page.getByRole('button', { name: 'New chat' }).first().click();
        const box = page.getByRole('textbox', { name: 'Message' });
        await box.fill('hello there');
        await box.press('Enter');
        await expect(page.getByText('Hello from the fake model.')).toBeVisible();
        await expect(page.getByRole('list', { name: 'Chats' }).getByText('hello there')).toBeVisible();
    });

    test('a script waits for approval, and a rejection is reported back', async ({ page }) => {
        await goto(page, '/chat');
        await page.getByRole('button', { name: 'New chat' }).first().click();
        const box = page.getByRole('textbox', { name: 'Message' });
        await box.fill('please run ls in the project');
        await box.press('Enter');
        await expect(page.getByText('Run a script on your runner')).toBeVisible();
        await expect(page.getByText('ls -la')).toBeVisible();
        await expect(page.getByText('Waiting for you')).toBeVisible();
        await expect(page.getByText('Approve it below to run it.')).toBeVisible();
        await page.getByRole('button', { name: 'Reject' }).click();
        await expect(page.getByText('Rejected', { exact: true })).toBeVisible();
        await expect(page.getByText('OK, I did not run it.')).toBeVisible();
    });

    test('an attached image goes to the model and shows on the message', async ({ page }) => {
        await goto(page, '/chat');
        await page.getByRole('button', { name: 'New chat' }).first().click();
        // A 1×1 PNG.
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
        await page.getByLabel('Attach files').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
        await expect(page.getByText('shot.png')).toBeVisible();
        await page.getByRole('textbox', { name: 'Message' }).fill('what is this?');
        await page.getByRole('button', { name: 'Send' }).click();
        await expect(page.getByText('I see your screenshot.')).toBeVisible();
        await expect(page.getByRole('img', { name: 'shot.png' })).toBeVisible();
    });

    test('the admin page shows Ollama with no key field', async ({ page }) => {
        await goto(page, '/admin/assistant');
        await expect(page.getByRole('combobox', { name: 'Provider' })).toContainText('Ollama');
        await expect(page.getByRole('textbox', { name: 'Model' })).toHaveValue('fake-model');
        await expect(page.getByLabel('API key')).toHaveCount(0);
    });
});
