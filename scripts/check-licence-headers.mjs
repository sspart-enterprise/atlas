#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Every source file says which licence it has and where the additional terms are (AGPL section 7).
// `--fix` adds the lines. The sample project is left out: it is copied into a user's own repo.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const HEADER = `// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
`;
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.tsx', '*.js', '*.mjs', '*.cjs', ':!packages/api/src/trial/sample'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
const missing = files.filter((f) => !readFileSync(f, 'utf8').slice(0, 400).includes(HEADER));

if (process.argv.includes('--fix')) {
    for (const f of missing) {
        const [, shebang, rest] = /^(#!.*\n)?([\s\S]*)$/.exec(readFileSync(f, 'utf8'));
        writeFileSync(f, (shebang ?? '') + HEADER + rest);
    }
} else if (missing.length) {
    console.error(`No licence lines in:\n${missing.join('\n')}\n\nAdd them with: node scripts/check-licence-headers.mjs --fix`);
    process.exit(1);
}
