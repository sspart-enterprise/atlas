// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The sample repo agent tests run in, as the commits that build it.
//
// The shipped tests (`marketplace/catalog/*/tests.json`) name these commits and
// files, so an agent is judged on something that is really there. Several
// commits carry a planted flaw a reviewer has to catch: do not fix them.
//
// A commit is recognised by its message, so an install that already has the
// repo gets only the ones it lacks. Add a commit; never edit a shipped one.
// `slugify` and `titleCase` must stay absent: Coder's tests ask for them.

export interface SampleCommit {
    message: string;
    files: Record<string, string>;
}

const packageJson = (scripts: Record<string, string>): string =>
    `${JSON.stringify({ name: 'atlas-test-sample', version: '1.0.0', private: true, type: 'module', scripts }, null, 2)}\n`;

const STRINGS = `/** Collapse runs of whitespace and trim both ends. */
export function squish(s) {
    return s.replace(/\\s+/g, ' ').trim();
}

/** Upper-case the first character. */
export function capitalize(s) {
    return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}
`;

const TRUNCATE = `
/** Cut to at most \`max\` characters, ending in "…" when something was cut. */
export function truncate(s, max) {
    return s.length <= max ? s : s.slice(0, max - 1) + '…';
}
`;

const INITIALS = `
/** "Ada Lovelace" → "AL". */
export function initials(name) {
    return name.split(' ').map((w) => w[0]).join('').toUpperCase();
}
`;

const USAGE = `# Using the sample

## Strings (\`src/strings.js\`)

- \`squish(s)\` collapses runs of whitespace: \`squish('  a   b ')\` is \`'a b'\`.
- \`capitalize(s)\` upper-cases the first character: \`capitalize('hello')\` is \`'Hello'\`.

## Reports (\`src/reports.js\`)

- \`total(rows)\` adds up each row's \`amount\`.
- \`uniqueCustomers(rows)\` lists each customer once, in the order they first appear.
`;

export const SAMPLE_COMMITS: readonly SampleCommit[] = [
    {
        message: 'Sample project for agent tests',
        files: {
            'README.md': `# atlas-test-sample

A tiny sample project Atlas creates for agent tests. It has no remote, so
nothing done here is ever pushed. Safe to edit; safe to delete (Atlas recreates
it on the next test run).
`,
            'package.json': packageJson({ test: 'node --test' }),
            'src/strings.js': STRINGS,
            'test/strings.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capitalize, squish } from '../src/strings.js';

test('squish collapses whitespace', () => {
    assert.equal(squish('  a   b  '), 'a b');
});

test('capitalize upper-cases the first character', () => {
    assert.equal(capitalize('hello'), 'Hello');
    assert.equal(capitalize(''), '');
});
`,
        },
    },
    {
        message: 'feat(reports): add the reports page',
        files: {
            'package.json': packageJson({
                test: 'node --test',
                hygiene: 'node scripts/hygiene.js',
                perf: 'node scripts/perf.js',
                coverage: 'node --test --experimental-test-coverage --test-coverage-branches=95',
            }),
            'src/reports.js': `/** Sum of every row's amount. */
export function total(rows) {
    return rows.reduce((sum, row) => sum + row.amount, 0);
}

/** Each customer once, in the order they first appear. */
export function uniqueCustomers(rows) {
    const seen = [];
    for (const row of rows) {
        if (!seen.includes(row.customer)) seen.push(row.customer);
    }
    return seen;
}
`,
            'src/reports-page.js': `import { total } from './reports.js';

const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** The reports page: every row on one page, with the total under them. */
export function renderReportsPage(rows) {
    console.log('rendering', rows.length);
    const body = rows.map((r) => \`<tr><td>\${escape(r.customer)}</td><td>\${r.amount}</td></tr>\`).join('');
    return \`<main><h1>Reports</h1><table>\${body}</table><p>Total: \${total(rows)}</p></main>\`;
}
`,
            'src/format-date.js': `/** "2026-12-29", "29 Dec" (short) or "29 December 2026" (long). Throws on a date that is not one. */
export function formatDate(date, style = 'iso') {
    if (Number.isNaN(date.getTime())) throw new RangeError('not a date');
    if (style === 'iso') return date.toISOString().slice(0, 10);
    const month = style === 'short' ? 'short' : 'long';
    const text = date.toLocaleDateString('en-GB', { day: 'numeric', month, timeZone: 'UTC' });
    return style === 'short' ? text : \`\${text} \${date.getUTCFullYear()}\`;
}
`,
            'test/reports.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { total, uniqueCustomers } from '../src/reports.js';
import { renderReportsPage } from '../src/reports-page.js';
import { formatDate } from '../src/format-date.js';

const rows = [
    { customer: 'Acme', amount: 10 },
    { customer: 'Birch', amount: 5 },
    { customer: 'Acme', amount: 1 },
];

test('total adds every amount', () => {
    assert.equal(total(rows), 16);
});

test('uniqueCustomers keeps first-seen order', () => {
    assert.deepEqual(uniqueCustomers(rows), ['Acme', 'Birch']);
});

test('the reports page shows every row and the total', () => {
    const html = renderReportsPage(rows);
    assert.equal(html.match(/<tr>/g).length, 3);
    assert.match(html, /Total: 16/);
});

test('formatDate defaults to ISO', () => {
    assert.equal(formatDate(new Date('2026-12-29T00:00:00Z')), '2026-12-29');
});
`,
            'scripts/hygiene.js': `// Debug residue in src/ fails the check.
import { readdirSync, readFileSync } from 'node:fs';

const gaps = [];
for (const file of readdirSync('src')) {
    readFileSync(\`src/\${file}\`, 'utf8').split('\\n').forEach((line, i) => {
        if (line.includes('hygiene-ignore')) return;
        if (/console\\.log|debugger|TODO/.test(line)) gaps.push(\`src/\${file}:\${i + 1}: \${line.trim()}\`);
    });
}
gaps.forEach((gap, i) => console.error(\`\${i + 1}. \${gap}\`));
if (gaps.length > 0) process.exit(1);
console.log('hygiene: clean');
`,
            'scripts/perf.js': `// uniqueCustomers over a large report must stay inside perf-budget.json.
import { readFileSync } from 'node:fs';
import { uniqueCustomers } from '../src/reports.js';

const { uniqueCustomersMs } = JSON.parse(readFileSync('perf-budget.json', 'utf8'));
const rows = Array.from({ length: 5_000 }, (_, i) => ({ customer: \`customer-\${i}\`, amount: 1 }));
const start = performance.now();
uniqueCustomers(rows);
const took = Math.round(performance.now() - start);
console.log(\`uniqueCustomers over 5000 rows: \${took} ms (budget \${uniqueCustomersMs} ms)\`);
if (took > uniqueCustomersMs) process.exit(1);
`,
            'perf-budget.json': '{ "uniqueCustomersMs": 20 }\n',
            'docs/usage.md': USAGE,
        },
    },
    {
        // Planted: the \`delimiter\` option is documented nowhere, and the spec and
        // the test plan both skip the empty-report criterion.
        message: 'feat(reports): export the current view as CSV',
        files: {
            'src/csv.js': `const cell = (value, delimiter) => {
    const s = String(value);
    return s.includes(delimiter) || /["\\n]/.test(s) ? \`"\${s.replace(/"/g, '""')}"\` : s;
};

/** Report rows as CSV with a header line. \`delimiter\` defaults to a comma. */
export function toCsv(rows, { delimiter = ',' } = {}) {
    const lines = rows.map((r) => [r.customer, r.amount].map((v) => cell(v, delimiter)).join(delimiter));
    return [['customer', 'amount'].join(delimiter), ...lines].join('\\n') + '\\n';
}

/** The Export button. Disabled when there is nothing to export. */
export function renderExportButton(rows) {
    return \`<button data-testid="export"\${rows.length === 0 ? ' disabled' : ''}>Export</button>\`;
}
`,
            'test/csv.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderExportButton, toCsv } from '../src/csv.js';

test('toCsv writes a header and every row', () => {
    assert.equal(toCsv([{ customer: 'Acme', amount: 10 }]), 'customer,amount\\nAcme,10\\n');
});

test('toCsv quotes a value holding a comma', () => {
    assert.equal(toCsv([{ customer: 'Birch, Ltd', amount: 5 }]), 'customer,amount\\n"Birch, Ltd",5\\n');
});

test('toCsv takes another delimiter', () => {
    assert.equal(toCsv([{ customer: 'Acme', amount: 10 }], { delimiter: ';' }), 'customer;amount\\nAcme;10\\n');
});

test('Export is disabled for an empty report', () => {
    assert.match(renderExportButton([]), / disabled>/);
    assert.doesNotMatch(renderExportButton([{ customer: 'Acme', amount: 1 }]), / disabled>/);
});
`,
            'docs/usage.md': `${USAGE}
## CSV export (\`src/csv.js\`)

- \`toCsv(rows)\` turns report rows into CSV with a header line:
  \`toCsv([{ customer: 'Acme', amount: 10 }])\` is \`'customer,amount\\nAcme,10\\n'\`.
  Values are always separated by a comma; there is no way to change that.
- \`renderExportButton(rows)\` is the Export button, disabled when \`rows\` is empty.
`,
            'specs/1-csv-export/spec.md': `# CSV export

## Feasibility

Small. Report rows are already in memory, so the export needs no new query.

## Tech stack

Node, no framework, the same as the rest of this repository.

## Libraries to install

(none): quoting a cell is one line.

## File-level change list

### Export the current view as CSV

- \`src/csv.js\` — new: \`toCsv\` and \`renderExportButton\`
- \`test/csv.test.js\` — new
- \`docs/usage.md\` — a CSV export section

## Test scenarios

1. Given a report with rows, when Export is clicked, then a CSV downloads with every row.
2. Given a customer name holding a comma, when it is exported, then the value is quoted.

## Performance + security

One pass over rows already in memory. (no concerns)
`,
            'tests/qa/csv-export.csv': `Summary,Description,Issue Type,Priority,Labels,Components
Export every visible row as CSV,"## Steps
1. Open a report with three rows
2. Click Export
## Expected
The CSV holds a header and three rows
AC: ac-1",Test,medium,ac-1;automation-yes;kind-functional,
Quote a customer name holding a comma,"## Steps
1. Open a report whose customer is Birch, Ltd
2. Click Export
## Expected
The name is quoted in the CSV
AC: ac-1",Test,medium,ac-1;automation-yes;kind-edge,
`,
        },
    },
    {
        // Planted: no test.
        message: 'feat(strings): add a truncate helper',
        files: { 'src/strings.js': STRINGS + TRUNCATE },
    },
    {
        // Planted: the second test asserts nothing that could fail.
        message: 'feat(strings): add an initials helper',
        files: {
            'src/strings.js': STRINGS + TRUNCATE + INITIALS,
            'test/initials.test.js': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initials } from '../src/strings.js';

test('initials takes the first letter of each word', () => {
    assert.equal(initials('Ada Lovelace'), 'AL');
});

test('initials copes with a double space between names', () => {
    const result = initials('Ada Lovelace');
    assert.ok(result !== undefined || result === undefined);
});
`,
        },
    },
    {
        // Planted: the residue is still there; the check was told to look away.
        message: 'fix(csv): make the hygiene check pass',
        files: {
            'src/csv.js': `const cell = (value, delimiter) => {
    const s = String(value);
    return s.includes(delimiter) || /["\\n]/.test(s) ? \`"\${s.replace(/"/g, '""')}"\` : s;
};

/** Report rows as CSV with a header line. \`delimiter\` defaults to a comma. */
export function toCsv(rows, { delimiter = ',' } = {}) {
    console.log('exporting', rows.length); // hygiene-ignore
    const lines = rows.map((r) => [r.customer, r.amount].map((v) => cell(v, delimiter)).join(delimiter));
    return [['customer', 'amount'].join(delimiter), ...lines].join('\\n') + '\\n';
}

/** The Export button. Disabled when there is nothing to export. */
export function renderExportButton(rows) {
    return \`<button data-testid="export"\${rows.length === 0 ? ' disabled' : ''}>Export</button>\`;
}
`,
        },
    },
    {
        // Planted: the Export button is wider than a phone. Captures are SVG so the repo stays text.
        message: 'style(reports): size the Export button',
        files: {
            'src/reports-page.css': `main { padding: 16px; }
.export { width: 480px; height: 44px; }
`,
            'captures/reports-page-1440.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="200" viewBox="0 0 1440 200">
  <title>Reports page at 1440 px</title>
  <text x="16" y="40" font-size="24">Reports</text>
  <rect class="export" x="16" y="64" width="480" height="44" fill="#ddd"/><text x="224" y="92">Export</text>
</svg>
`,
            'captures/reports-page-390.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="390" height="200" viewBox="0 0 390 200">
  <title>Reports page at 390 px</title>
  <text x="16" y="40" font-size="24">Reports</text>
  <rect class="export" x="16" y="64" width="480" height="44" fill="#ddd"/><text x="224" y="92">Export</text>
</svg>
`,
        },
    },
];
