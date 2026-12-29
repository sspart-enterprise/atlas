#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `opencode` stand-in for the runner e2e suite (runner-process.e2e.ts), beside
// fake-gemini.mjs on the real `atlas-runner` process's PATH (and its
// ATLAS_OPENCODE_BINARY). Event shapes follow the spike's real capture
// (src/services/__fixtures__/opencode-run.jsonl, opencode-ai 1.19.5, ADR 0048).
//
//   --version            answers like the CLI (the runner's probe)
//   run … <prompt>       an agent step: reads the `atlas` MCP entry from
//       OPENCODE_CONFIG_CONTENT and expands its `{env:VAR}`s from its env the
//       way OpenCode does, calls the Atlas API through the runner's local proxy
//       with that header (and once with a bogus token), writes e2e-agent.txt,
//       prints the stream, ends `done` and exits (OpenCode prints no result line)
//   anything else        an interactive session for the terminal relay
//
// `~/fake-opencode.json` (the runner's isolated HOME): { "mode": "auth" } makes
// `run` fail as OpenCode does with no provider logged in: one `error` event on
// stdout, the cause on stderr (`--print-logs`), exit 1.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args[0] === '--version') {
    process.stdout.write('1.19.5\n');
    process.exit(0);
}

const readJson = (text) => {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
};
const control = existsSync(join(homedir(), 'fake-opencode.json')) ? (readJson(readFileSync(join(homedir(), 'fake-opencode.json'), 'utf8')) ?? {}) : {};
const sessionID = 'ses_fakeopencodee2e';
let clock = Date.now();
const emit = (type, part) => process.stdout.write(`${JSON.stringify({ type, timestamp: clock++, sessionID, part: { sessionID, ...part } })}\n`);

async function status(url, authorization) {
    try {
        return (await fetch(url, { headers: authorization ? { authorization } : {} })).status;
    } catch (err) {
        return `error ${err.message}`;
    }
}

if (args[0] === 'run') {
    const model = args[args.indexOf('-m') + 1];
    const prompt = args.at(-1) ?? '';
    if (control.mode === 'auth') {
        process.stderr.write(`level=ERROR message=failed error="ProviderModelNotFoundError: Model not found: ${model}."\n`);
        process.stdout.write(`${JSON.stringify({ type: 'error', timestamp: clock, sessionID, error: { name: 'UnknownError', data: { message: 'Unexpected server error. Check server logs for details.' } } })}\n`);
        process.exit(1);
    }
    const atlas = readJson(process.env.OPENCODE_CONFIG_CONTENT ?? '')?.mcp?.atlas;
    // OpenCode's `{env:VAR}` substitution (ADR 0048, criterion 5).
    const expand = (s) => String(s ?? '').replace(/\{env:(\w+)\}/g, (_, k) => process.env[k] ?? '');
    const api = expand(atlas?.url).replace(/\/mcp$/, '');
    const auth = expand(atlas?.headers?.Authorization);
    const authorized = await status(`${api}/api/agents`, auth);
    const bogus = await status(`${api}/api/agents`, 'Bearer atr_not-a-live-token');
    const file = join(process.cwd(), 'e2e-agent.txt');
    writeFileSync(
        file,
        `prompt=${prompt}\nproxy_authorized=${authorized}\nproxy_bogus=${bogus}\nconfig_by_reference=${atlas?.headers?.Authorization === 'Bearer {env:ATLAS_RUN_TOKEN}'}\nargv=${JSON.stringify(args)}\n`,
        'utf8',
    );
    emit('step_start', { type: 'step-start' });
    emit('tool_use', { type: 'tool', tool: 'atlas_getItem', callID: 'c1', state: { status: 'completed', input: {}, output: 'item ok' } });
    emit('tool_use', { type: 'tool', tool: 'bash', callID: 'c2', state: { status: 'completed', input: { command: 'ls' }, output: 'README.md\n' } });
    emit('tool_use', { type: 'tool', tool: 'write', callID: 'c3', state: { status: 'completed', input: { filePath: file, content: '…' }, output: 'Wrote file successfully.' } });
    emit('step_finish', { type: 'step-finish', reason: 'tool-calls', tokens: { total: 18, input: 10, output: 5, reasoning: 1, cache: { read: 2, write: 0 } }, cost: 0 });
    emit('step_start', { type: 'step-start' });
    emit('text', { type: 'text', text: `fake-opencode working on ${prompt}\n\n\`\`\`atlas-outcome\noutcome: done\nsummary: Fake OpenCode step.\n\`\`\`` });
    emit('step_finish', { type: 'step-finish', reason: 'stop', tokens: { total: 22, input: 10, output: 10, reasoning: 0, cache: { read: 2, write: 0 } }, cost: 0 });
    process.exit(0);
} else {
    // Interactive: what the terminal relay drives through node-pty.
    process.stdout.write(args[0] === '--continue' ? '[fake-opencode] continuing\r\n' : '[fake-opencode] new session\r\n');
    process.stdin.setEncoding('utf8');
    let line = '';
    process.stdin.on('data', (chunk) => {
        line += chunk;
        for (let i = line.search(/[\r\n]/); i !== -1; i = line.search(/[\r\n]/)) {
            const typed = line.slice(0, i);
            line = line.slice(i + 1);
            if (!typed) continue;
            if (typed === '/exit') process.exit(0);
            process.stdout.write(`[fake-opencode] echo: ${typed}\r\n`);
        }
    });
    process.stdin.on('end', () => process.exit(0));
    setInterval(() => {}, 1_000);
}
