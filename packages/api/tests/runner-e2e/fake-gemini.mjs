#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `gemini` stand-in for the runner e2e suite (runner-process.e2e.ts), beside
// fake-codex.mjs on the real `atlas-runner` process's PATH (and its
// ATLAS_GEMINI_BINARY). Event shapes follow the stream-json fixture
// (src/services/__fixtures__/gemini-stream.jsonl, @google/gemini-cli 0.68.0
// as read from its source; unverified against a live run, pilot P11).
//
//   --version            answers like the CLI (the runner's probe)
//   -p <prompt> …        an agent step: loads the `atlas` MCP entry from
//       $GEMINI_CLI_HOME/.gemini/settings.json and expands its `${VAR}`s from
//       its env the way Gemini does at settings load, calls the Atlas API
//       through the runner's local proxy with that header (and once with a
//       bogus token), writes e2e-agent.txt, prints the stream, ends `done`,
//       then lingers 10 s (the runner's grace kill must still report success)
//   anything else        an interactive session for the terminal relay
//
// `~/fake-gemini.json` (the runner's isolated HOME): { "mode": "auth" } makes
// `-p` fail as Gemini does with no auth method (exit 41).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args[0] === '--version') {
    process.stdout.write('0.68.0 (fake-gemini e2e)\n');
    process.exit(0);
}

const readJson = (file) => {
    try {
        return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    } catch {
        return null;
    }
};
const control = readJson(join(homedir(), 'fake-gemini.json')) ?? {};
const emit = (obj) => process.stdout.write(`${JSON.stringify({ timestamp: new Date().toISOString(), ...obj })}\n`);

async function status(url, authorization) {
    try {
        return (await fetch(url, { headers: authorization ? { authorization } : {} })).status;
    } catch (err) {
        return `error ${err.message}`;
    }
}

const p = args.indexOf('-p');
if (p !== -1) {
    const prompt = args[p + 1] ?? '';
    if (control.mode === 'auth') {
        process.stderr.write(
            `Please set an Auth method in your ${join(homedir(), '.gemini', 'settings.json')} or specify one of the following environment variables before running: GEMINI_API_KEY, GOOGLE_GENAI_USE_VERTEXAI, GOOGLE_GENAI_USE_GCA\n`,
        );
        process.exit(41);
    }
    const settingsFile = join(process.env.GEMINI_CLI_HOME || homedir(), '.gemini', 'settings.json');
    const atlas = readJson(settingsFile)?.mcpServers?.atlas;
    // Gemini's load-time expansion of `${VAR}` from the child's env (ADR 0047 G2).
    const expand = (s) => String(s ?? '').replace(/\$\{(\w+)\}/g, (_, k) => process.env[k] ?? '');
    const mcpUrl = expand(atlas?.url);
    const auth = expand(atlas?.headers?.Authorization);
    const api = mcpUrl.replace(/\/mcp$/, '');
    const authorized = await status(`${api}/api/agents`, auth);
    const bogus = await status(`${api}/api/agents`, 'Bearer atr_not-a-live-token');
    const file = join(process.cwd(), 'e2e-agent.txt');
    writeFileSync(
        file,
        `prompt=${prompt}\nproxy_authorized=${authorized}\nproxy_bogus=${bogus}\nsettings_path_set=${atlas?.headers?.Authorization === 'Bearer ${ATLAS_RUN_TOKEN}'}\nargv=${JSON.stringify(args)}\n`,
        'utf8',
    );
    emit({ type: 'init', session_id: '00000000-0000-0000-0000-000000000000', model: args[args.indexOf('-m') + 1] });
    emit({ type: 'message', role: 'user', content: prompt });
    emit({ type: 'tool_use', tool_name: 'run_shell_command', tool_id: 't1', parameters: { command: 'ls', description: 'List files' } });
    emit({ type: 'tool_result', tool_id: 't1', status: 'success', output: 'README.md' });
    emit({ type: 'tool_use', tool_name: 'write_file', tool_id: 't2', parameters: { file_path: file, content: '…' } });
    emit({ type: 'tool_result', tool_id: 't2', status: 'success', output: `Wrote ${file}` });
    emit({ type: 'message', role: 'assistant', content: `fake-gemini working on ${prompt}\n\n`, delta: true });
    emit({ type: 'message', role: 'assistant', content: '```atlas-outcome\noutcome: done\nsummary: Fake Gemini step.\n```', delta: true });
    emit({ type: 'result', status: 'success', stats: { total_tokens: 30, input_tokens: 10, output_tokens: 20, cached: 4, duration_ms: 100, tool_calls: 2 } });
    setTimeout(() => process.exit(0), 10_000);
} else {
    // Interactive: what the terminal relay drives through node-pty.
    process.stdout.write(args[0] === '--resume' ? '[fake-gemini] resuming latest\r\n' : '[fake-gemini] new session\r\n');
    process.stdin.setEncoding('utf8');
    let line = '';
    process.stdin.on('data', (chunk) => {
        line += chunk;
        for (let i = line.search(/[\r\n]/); i !== -1; i = line.search(/[\r\n]/)) {
            const typed = line.slice(0, i);
            line = line.slice(i + 1);
            if (!typed) continue;
            if (typed === '/quit') process.exit(0);
            process.stdout.write(`[fake-gemini] echo: ${typed}\r\n`);
        }
    });
    process.stdin.on('end', () => process.exit(0));
    setInterval(() => {}, 1_000);
}
