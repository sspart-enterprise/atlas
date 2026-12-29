// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `gh` stand-in for the runner e2e suite (runner-process.e2e.ts), first on the
// real `atlas-runner` process's PATH. The runner spawns `gh` without a shell, so
// on Windows it must be an .exe: there `gh.exe` is a hard link to node.exe and
// this file is preloaded through NODE_OPTIONS (a no-op in any other node
// process); node has already path-resolved argv[1], so its basename is the
// subcommand. Elsewhere `gh` is a shell script running this file.
//
//   --version / auth status          the runner's probe (logged in)
//   pr create … / pr edit / pr view <branch> --json url   opens "the" PR: prints PR_URL
//                                    (create/edit save their --body to ~/fake-gh-pr-body.md)
//   pr view <url> --json …           the PR as gh prints it; `~/fake-gh.json` { "state": "MERGED" } sets its state (default OPEN)
const { existsSync, readFileSync, writeFileSync, writeSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, join } = require('node:path');

const PR_URL = 'https://github.com/atlas-e2e-fake/repo/pull/7';

function main(args) {
    const out = (s) => writeSync(1, `${s}\n`);
    const [cmd, sub, target] = args;
    if (cmd === '--version') return out('gh version 0.0.0-fake (e2e)'), 0;
    if (cmd === 'auth' && sub === 'status') return 0;
    if (cmd === 'pr' && (sub === 'create' || sub === 'edit')) {
        const body = args.indexOf('--body');
        if (body >= 0) writeFileSync(join(homedir(), 'fake-gh-pr-body.md'), args[body + 1] ?? '');
        return out(PR_URL), 0;
    }
    if (cmd === 'pr' && sub === 'view' && target === PR_URL) {
        const control = join(homedir(), 'fake-gh.json');
        const state = existsSync(control) ? JSON.parse(readFileSync(control, 'utf8')).state : 'OPEN';
        return out(JSON.stringify({ state, headRefOid: 'e2e-head-sha', statusCheckRollup: [] })), 0;
    }
    if (cmd === 'pr' && sub === 'view') return out(PR_URL), 0;
    writeSync(2, `fake gh: unsupported ${args.join(' ')}\n`);
    return 1;
}

const asPreload = /^gh(\.exe)?$/i.test(basename(process.execPath));
if (asPreload) process.exit(main([basename(process.argv[1] ?? ''), ...process.argv.slice(2)]));
else if (require.main === module) process.exit(main(process.argv.slice(2)));
