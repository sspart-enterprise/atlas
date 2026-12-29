// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// `glab` stand-in for the runner e2e suite (runner-process.e2e.ts), beside
// fake-gh.cjs and loaded the same way: a shell script elsewhere, and on Windows
// `glab.exe` (a hard link to node.exe) with this file preloaded through
// NODE_OPTIONS, a no-op in any other node process.
//
//   --version / auth status          the runner's probe (logged in)
//   config get host                  the host glab is configured for: gitlab.com
//   mr create … / mr update …        opens "the" MR: prints MR_URL (saves --description to ~/fake-glab-mr-body.md);
//                                    refused without `--repo REPO_URL`, and create without `--source-branch <branch>`
//   mr view <branch> … --output json the MR's web_url
//   api --hostname=gitlab.com projects/atlas-e2e-fake%2Frepo/merge_requests/7
//                                    the MR as GitLab's API returns it; `~/fake-glab.json` { "state": "merged" } sets its state (default opened)
const { existsSync, readFileSync, writeFileSync, writeSync } = require('node:fs');
const { homedir } = require('node:os');
const { basename, join } = require('node:path');

const MR_URL = 'https://gitlab.com/atlas-e2e-fake/repo/-/merge_requests/7';
// The test repo's git_url: glab must be pinned to it, not to the checkout's remote.
const REPO_URL = 'https://gitlab.com/atlas-e2e-fake/repo.git';
const MR_API = 'projects/atlas-e2e-fake%2Frepo/merge_requests/7';

function main(args) {
    const out = (s) => writeSync(1, `${s}\n`);
    const [cmd, sub] = args;
    if (cmd === '--version') return out('glab 0.0.0-fake (e2e)'), 0;
    if (cmd === 'auth' && sub === 'status') return 0;
    if (cmd === 'config' && sub === 'get' && args[2] === 'host') return out('gitlab.com'), 0;
    if (cmd === 'mr' && (sub === 'create' || sub === 'update')) {
        const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
        const branch = sub === 'create' ? flag('--source-branch') : args[2];
        if (flag('--repo') !== REPO_URL || !branch || branch.startsWith('-')) {
            writeSync(2, `fake glab: mr ${sub} needs --repo ${REPO_URL} and a source branch: ${args.join(' ')}\n`);
            return 1;
        }
        const body = args.indexOf('--description');
        if (body >= 0) writeFileSync(join(homedir(), 'fake-glab-mr-body.md'), args[body + 1] ?? '');
        return out(MR_URL), 0;
    }
    if (cmd === 'mr' && sub === 'view' && args.includes('--output')) return out(JSON.stringify({ iid: 7, web_url: MR_URL })), 0;
    if (cmd === 'api' && sub === '--hostname=gitlab.com' && args[2] === MR_API) {
        const control = join(homedir(), 'fake-glab.json');
        const state = existsSync(control) ? JSON.parse(readFileSync(control, 'utf8')).state : 'opened';
        return out(JSON.stringify({ iid: 7, state, sha: 'e2e-head-sha', web_url: MR_URL, head_pipeline: null })), 0;
    }
    writeSync(2, `fake glab: unsupported ${args.join(' ')}\n`);
    return 1;
}

const asPreload = /^glab(\.exe)?$/i.test(basename(process.execPath));
if (asPreload) process.exit(main([basename(process.argv[1] ?? ''), ...process.argv.slice(2)]));
else if (require.main === module) process.exit(main(process.argv.slice(2)));
