#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `claude` stand-in for the runner e2e suite (runner-process.e2e.ts). It sits
// first on the real `atlas-runner` process's PATH (and is its
// ATLAS_CLAUDE_BINARY), so every agent step, one-shot prompt and terminal the
// runner starts lands here instead of the real CLI.
//
//   --version                         answers like the CLI (the runner's probe)
//   --print --output-format stream-json   an agent step: writes a file in its cwd,
//       calls the Atlas API through the runner's local proxy with its run token
//       (and once with a bogus token), streams transcript lines, ends `done`
//   --print (text)                    a one-shot prompt: echoes what it was asked
//   anything else                     an interactive session for the terminal relay
//
// `~/fake-claude.json` (the runner's isolated HOME) tunes an agent step:
// { "lines": extra transcript lines, "sleepMs": pause before finishing }.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args[0] === '--version') {
    process.stdout.write('9.9.9 (fake-claude e2e)\n');
    process.exit(0);
}

const control = (() => {
    const file = join(homedir(), 'fake-claude.json');
    try {
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    } catch {
        return {};
    }
})();

function readStdin() {
    return new Promise((resolve) => {
        let buf = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (c) => (buf += c));
        process.stdin.on('end', () => resolve(buf));
    });
}

async function status(url, token) {
    try {
        const res = await fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {} });
        return res.status;
    } catch (err) {
        return `error ${err.message}`;
    }
}

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

if (args.includes('--print') && args.includes('stream-json') && args.includes('--mcp-config')) {
    const prompt = await readStdin();
    const api = process.env.ATLAS_API_URL ?? '';
    const authorized = await status(`${api}/api/agents`, process.env.ATLAS_RUN_TOKEN ?? '');
    const bogus = await status(`${api}/api/agents`, 'atr_not-a-live-token');
    writeFileSync(join(process.cwd(), 'e2e-agent.txt'), `prompt=${prompt.trim()}\nproxy_authorized=${authorized}\nproxy_bogus=${bogus}\n`, 'utf8');
    emit({ type: 'system', subtype: 'init', session_id: 'fake', model: 'fake' });
    emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `fake-claude working on ${prompt.trim()}` }] } });
    for (let i = 0; i < (control.lines ?? 0); i++) emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `bulk line ${i} ${'x'.repeat(200)}` }] } });
    if (control.sleepMs) await new Promise((r) => setTimeout(r, control.sleepMs));
    emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        total_cost_usd: 0.0123,
        usage: { input_tokens: 10, output_tokens: 20 },
        result: 'Wrote e2e-agent.txt.\n\n```atlas-outcome\noutcome: done\nsummary: Fake CLI step.\n```',
    });
    process.exit(0);
}

if (args.includes('--print')) {
    const prompt = await readStdin();
    process.stdout.write(`FAKE-ONESHOT: ${prompt.trim().slice(0, 80)}\n`);
    process.exit(0);
}

// Interactive: what the terminal relay drives through node-pty.
let sid = null;
let resume = null;
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--session-id') sid = args[++i];
    else if (args[i] === '--resume') resume = args[++i];
}
process.stdout.write(resume ? `[fake-claude] resuming session ${resume}\r\n` : `[fake-claude] new session ${sid ?? '(no id)'}\r\n`);
const id = sid ?? resume;
if (id) {
    // Real Claude's encoding: every non-alphanumeric becomes '-', leading dash kept.
    const dir = join(homedir(), '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9-]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify({ type: 'assistant', sessionId: id, message: { role: 'assistant', content: '[fake] hello from fake claude' } })}\n`, { flag: 'a' });
}
process.stdin.setEncoding('utf8');
let line = '';
process.stdin.on('data', (chunk) => {
    line += chunk;
    for (let i = line.search(/[\r\n]/); i !== -1; i = line.search(/[\r\n]/)) {
        const typed = line.slice(0, i);
        line = line.slice(i + 1);
        if (!typed) continue;
        if (typed === '/exit') process.exit(0);
        process.stdout.write(`[fake-claude] echo: ${typed}\r\n`);
    }
});
process.stdin.on('end', () => process.exit(0));
setInterval(() => {}, 1_000);
