#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `codex` stand-in for the runner e2e suite (runner-process.e2e.ts), beside
// fake-claude.mjs on the real `atlas-runner` process's PATH (and its
// ATLAS_CODEX_BINARY). Event shapes follow the Task 1 fixtures for
// codex-cli 0.167.1 (hand-written, unverified against a live run).
//
//   --version               answers like the CLI (the runner's probe)
//   exec … --json … -       an agent step: reads the prompt on stdin, writes a
//       file in its cwd, calls the Atlas API through the runner's local proxy
//       with its run token (and once with a bogus token), prints the JSONL
//       stream, ends `done`
//   anything else           an interactive session for the terminal relay;
//       writes a rollout under $CODEX_HOME (default ~/.codex)/sessions
//
// `~/fake-codex.json` (the runner's isolated HOME): { "mode": "auth" } makes
// `exec` fail as a CLI that is not logged in.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (args[0] === '--version') {
    process.stdout.write('codex-cli 9.9.9 (fake-codex e2e)\n');
    process.exit(0);
}

const control = (() => {
    const file = join(homedir(), 'fake-codex.json');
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
        const res = await fetch(url, {
            headers: token ? { authorization: `Bearer ${token}` } : {},
        });
        return res.status;
    } catch (err) {
        return `error ${err.message}`;
    }
}

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

if (args[0] === 'exec' && args.includes('--json') && args.at(-1) === '-') {
    const prompt = (await readStdin()).trim();
    if (control.mode === 'auth') {
        emit({ type: 'turn.failed', error: { message: 'not logged in' } });
        process.stderr.write('Not logged in. Run codex login.\n');
        process.exit(1);
    }
    const api = process.env.ATLAS_API_URL ?? '';
    const token = process.env.ATLAS_RUN_TOKEN ?? '';
    const authorized = await status(`${api}/api/agents`, token);
    const bogus = await status(`${api}/api/agents`, 'atr_not-a-live-token');
    const file = join(process.cwd(), 'e2e-agent.txt');
    const commandFile = /\.claude\/commands\/atlas-[\w-]+\.md/.exec(prompt)?.[0];
    writeFileSync(
        file,
        `prompt=${prompt}\ncommand_file=${Boolean(commandFile) && existsSync(join(process.cwd(), commandFile))}\nproxy_authorized=${authorized}\nproxy_bogus=${bogus}\ntoken_in_argv=${Boolean(token) && args.some((a) => a.includes(token))}\nargv=${JSON.stringify(args)}\n`,
        'utf8'
    );
    emit({ type: 'thread.started', thread_id: '00000000-0000-0000-0000-000000000000' });
    emit({ type: 'turn.started' });
    emit({
        type: 'item.started',
        item: {
            id: 'item_1',
            type: 'command_execution',
            command: 'bash -lc ls',
            aggregated_output: '',
            exit_code: null,
            status: 'in_progress',
        },
    });
    emit({
        type: 'item.updated',
        item: {
            id: 'item_0',
            type: 'todo_list',
            items: [{ text: 'write e2e-agent.txt', completed: false }],
        },
    });
    emit({
        type: 'item.completed',
        item: {
            id: 'item_1',
            type: 'command_execution',
            command: 'bash -lc ls',
            aggregated_output: 'e2e-agent.txt\n',
            exit_code: 0,
            status: 'completed',
        },
    });
    emit({
        type: 'item.completed',
        item: {
            id: 'item_2',
            type: 'file_change',
            changes: [{ path: file, kind: 'add' }],
            status: 'completed',
        },
    });
    emit({
        type: 'item.completed',
        item: {
            id: 'item_3',
            type: 'agent_message',
            text: `fake-codex working on ${prompt}\n\n\`\`\`atlas-outcome\noutcome: done\nsummary: Fake Codex step.\n\`\`\``,
        },
    });
    emit({
        type: 'turn.completed',
        usage: {
            input_tokens: 10,
            cached_input_tokens: 4,
            output_tokens: 20,
            reasoning_output_tokens: 0,
            cache_write_input_tokens: 0,
        },
    });
    process.exit(0);
}

// Interactive: what the terminal relay drives through node-pty.
const resume = args[0] === 'resume' && args[1] === '--last';
process.stdout.write(
    resume ? '[fake-codex] resuming last session\r\n' : '[fake-codex] new session\r\n'
);
const dir = join(
    process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'),
    'sessions',
    '2026',
    '11',
    '10'
);
mkdirSync(dir, { recursive: true });
appendFileSync(
    join(dir, 'rollout-fake.jsonl'),
    [
        {
            timestamp: '2026-11-10T10:00:00.000Z',
            ordinal: 0,
            type: 'session_meta',
            payload: {
                id: '00000000-0000-0000-0000-000000000000',
                cwd: process.cwd(),
                originator: 'codex_cli',
                cli_version: '9.9.9',
            },
        },
        {
            timestamp: '2026-11-10T10:00:05.000Z',
            ordinal: 1,
            type: 'event_msg',
            payload: {
                type: 'token_count',
                info: {
                    total_token_usage: {
                        input_tokens: 10,
                        cached_input_tokens: 4,
                        output_tokens: 20,
                        reasoning_output_tokens: 0,
                        total_tokens: 30,
                    },
                },
            },
        },
        // Ignored by the reader; real 0.167.1 rollouts carry it beside token_count.
        {
            timestamp: '2026-11-10T10:00:05.000Z',
            ordinal: 2,
            type: 'token_usage_record',
            payload: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 20 },
        },
    ]
        .map((l) => `${JSON.stringify(l)}\n`)
        .join('')
);
process.stdin.setEncoding('utf8');
let line = '';
process.stdin.on('data', (chunk) => {
    line += chunk;
    for (let i = line.search(/[\r\n]/); i !== -1; i = line.search(/[\r\n]/)) {
        const typed = line.slice(0, i);
        line = line.slice(i + 1);
        if (!typed) continue;
        if (typed === '/exit') process.exit(0);
        process.stdout.write(`[fake-codex] echo: ${typed}\r\n`);
    }
});
process.stdin.on('end', () => process.exit(0));
setInterval(() => {}, 1_000);
