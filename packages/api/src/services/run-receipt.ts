// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { db } from '../db/kysely-client.js';
import { finishedRun } from './analytics-window.js';
import { listGateResultsForRun } from './run-gate-results.js';
import { appLog } from './app-log.js';

// The "Run receipt" section of a Task's PR description (ADR 0015): who worked
// on the Task, on which model, what it cost, and what the checks said. The
// description is rewritten on every delivery, so the receipt stays current.
//
// Best-effort like `recordGateResult`: a receipt is evidence about the run,
// not part of delivery, so any failure logs and leaves the receipt out.

// Backslashes first, so a name ending in `\` cannot unescape the pipe that follows.
const cell = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
// Inside a code span a backslash does not escape, so a backtick is swapped out.
const code = (text: string) => text.replace(/\s+/g, ' ').replace(/`/g, "'").trim().slice(0, 80);
const usd = (n: number | null) => (n === null ? 'n/a' : `$${n.toFixed(2)}`);

export async function runReceiptLines(run: { id: string; item_id: string | null }): Promise<string[]> {
    const taskId = run.item_id;
    if (!taskId) return [];
    try {
        const agents = await db
            .selectFrom('agent_runs as r')
            .innerJoin('items as i', 'i.id', 'r.item_id')
            .select(['r.agent_name', 'r.model'])
            .select((eb) => [eb.fn.countAll<string>().as('runs'), eb.fn.sum<string | null>('r.total_cost_usd').as('cost')])
            .where((eb) => eb.or([eb('i.id', '=', taskId), eb('i.parent_id', '=', taskId)]))
            .where(finishedRun('r.status'))
            .groupBy(['r.agent_name', 'r.model'])
            .execute();
        const rows = agents
            .map((a) => ({ agent: a.agent_name ?? 'Deleted agent', model: a.model ?? 'default', runs: Number(a.runs), cost: a.cost === null ? null : Number(a.cost) }))
            .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || a.agent.localeCompare(b.agent));

        const children = await db.selectFrom('workflow_runs').select('id').where('parent_workflow_run_id', '=', run.id).execute();
        const gates = (await Promise.all([run.id, ...children.map((c) => c.id)].map(listGateResultsForRun)))
            .flat()
            .sort((a, b) => a.created_at.localeCompare(b.created_at));
        const lastVerdict = new Map<string, (typeof gates)[number]>();
        for (const g of gates) lastVerdict.set(`${g.command ?? g.script_id}\0${g.repo_id ?? ''}`, g);
        const checks = [...lastVerdict.values()];

        const lines = ['', '## Run receipt', ''];
        if (rows.length === 0) {
            lines.push('No agent runs.');
        } else {
            const costs = rows.filter((r) => r.cost !== null).map((r) => r.cost ?? 0);
            const total = costs.length ? costs.reduce((s, c) => s + c, 0) : null;
            const runs = rows.reduce((s, r) => s + r.runs, 0);
            lines.push(
                '| Agent | Model | Runs | Cost |',
                '|---|---|---|---|',
                ...rows.map((r) => `| ${cell(r.agent)} | ${cell(r.model)} | ${r.runs} | ${usd(r.cost)} |`),
                '',
                `**Total: ${usd(total)}** across ${runs} agent run${runs === 1 ? '' : 's'}.`,
            );
        }
        if (checks.length) {
            const passed = checks.filter((c) => c.verdict === 'pass').length;
            const failed = checks.filter((c) => c.verdict === 'fail').length;
            const other = checks.length - passed - failed;
            lines.push(
                '',
                `Checks: ${passed} passed, ${failed} failed${other ? `, ${other} other` : ''}.`,
                ...checks.map((c) => `- \`${code(c.command ?? c.script_id)}\`${c.repo_name ? ` (${cell(c.repo_name)})` : ''} — ${c.verdict}`),
            );
        }
        lines.push('', "_Costs are this Task's finished agent runs when Atlas pushed; writing an agent's memory after a run is added later, in Atlas. Checks are from this run. Updated by Atlas each time it pushes to this pull request._");
        return lines;
    } catch (err) {
        appLog().warn({ err, runId: run.id }, 'run receipt left out of the PR description');
        return [];
    }
}
