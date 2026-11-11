import { db } from '../db/kysely-client.js';
import { ATLAS_VERSION } from '../config.js';
import { readCatalogLock } from '../marketplace/catalog-lock.js';
import type { AgentScore } from './agent-scorecard.js';

// Golden-set scorecards stored as snapshots (ADR 0023): written by
// `eval:score`, read by the Fleet performance page.

interface EvalTotals {
    runs: number;
    dispatches: number;
    cost_usd: number;
    wall_clock_s: number;
    gate_results: number;
    gate_failures: number;
    /** null where the scorecard predates the field (an import). */
    gate_skipped: number | null;
    fixtures_checked: number | null;
    fixtures_failed: number | null;
    /** Runs that opened at least one PR; computed here from `runs[].pr_urls`. */
    runs_with_pr: number;
}
interface EvalRunRow {
    id: string;
    item_id: string | null;
    status: string;
    fixture: { fixture_id: string; passed: boolean; failures: string[] } | null;
    dispatches: number;
    cost_usd: number;
    wall_clock_s: number;
    loop_count: number;
    pr_urls: string[];
    gates: Array<{ script_id: string; verdict: string }>;
}
interface EvalAgentVersions {
    /** From catalog.lock.json at scoring time; null for an agent not in the catalog, and on imports. */
    catalog_version: number | null;
    catalog_hash: string | null;
    /** What the scored runs themselves recorded. */
    prompt_versions: number[];
    models: string[];
    efforts: string[];
}
export interface EvalScorecardSummary {
    id: string;
    label: string;
    generated_at: string;
    /** null on an import: the file does not say. */
    atlas_version: string | null;
    source: 'score' | 'import';
    totals: EvalTotals;
}
export interface EvalScorecard extends EvalScorecardSummary {
    agents: AgentScore[];
    runs: EvalRunRow[];
    versions: Record<string, EvalAgentVersions>;
}
export interface SaveScorecardInput {
    label: string;
    generated_at: string;
    source: 'score' | 'import';
    scope: unknown;
    totals: Record<string, number>;
    agents: AgentScore[];
    runs: Array<Record<string, unknown>>;
    /** agent_id → prompt versions seen in the scored steps; omitted on import. */
    prompt_versions?: Record<string, number[]>;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' ? v : null);

function toRunRow(r: Record<string, unknown>): EvalRunRow {
    const gates = Array.isArray(r['gates']) ? (r['gates'] as Array<{ script_id: string; verdict: string }>) : [];
    return {
        id: String(r['id']),
        item_id: typeof r['item_id'] === 'string' ? r['item_id'] : null,
        status: String(r['status']),
        fixture: (r['fixture'] as EvalRunRow['fixture'] | undefined) ?? null,
        dispatches: num(r['dispatches']),
        cost_usd: num(r['cost_usd']),
        wall_clock_s: num(r['wall_clock_s']),
        loop_count: num(r['loop_count']),
        pr_urls: Array.isArray(r['pr_urls']) ? (r['pr_urls'] as string[]) : [],
        gates: gates.map((g) => ({ script_id: g.script_id, verdict: g.verdict })),
    };
}

export async function saveScorecard(input: SaveScorecardInput): Promise<string> {
    const scored = input.source === 'score';
    const lock = scored ? readCatalogLock() : {};
    const runs = input.runs.map(toRunRow);
    const t = input.totals;
    const totals: EvalTotals = {
        runs: num(t['runs']),
        dispatches: num(t['dispatches']),
        cost_usd: num(t['cost_usd']),
        wall_clock_s: num(t['wall_clock_s']),
        gate_results: num(t['gate_results']),
        gate_failures: num(t['gate_failures']),
        gate_skipped: numOrNull(t['gate_skipped']),
        fixtures_checked: numOrNull(t['fixtures_checked']),
        fixtures_failed: numOrNull(t['fixtures_failed']),
        runs_with_pr: runs.filter((r) => r.pr_urls.length > 0).length,
    };
    const versions: Record<string, EvalAgentVersions> = {};
    for (const a of input.agents) {
        const entry = lock[a.agent_id];
        versions[a.agent_id] = {
            catalog_version: entry?.version ?? null,
            catalog_hash: entry?.hash ?? null,
            prompt_versions: [...(input.prompt_versions?.[a.agent_id] ?? [])].sort((x, y) => x - y),
            models: Object.keys(a.models),
            efforts: Object.keys(a.efforts),
        };
    }
    const inserted = await db
        .insertInto('eval_scorecards')
        .values({
            label: input.label,
            generated_at: input.generated_at,
            atlas_version: scored ? ATLAS_VERSION : null,
            source: input.source,
            scope: JSON.stringify(input.scope ?? {}),
            totals: JSON.stringify(totals),
            agents: JSON.stringify(input.agents),
            runs: JSON.stringify(runs),
            versions: JSON.stringify(versions),
        })
        .onConflict((oc) => oc.constraint('eval_scorecards_once').doNothing())
        .returning('id')
        .executeTakeFirst();
    if (inserted) return inserted.id;
    const existing = await db
        .selectFrom('eval_scorecards')
        .select('id')
        .where('generated_at', '=', new Date(input.generated_at))
        .where('label', '=', input.label)
        .executeTakeFirstOrThrow();
    return existing.id;
}

export async function listScorecards(limit = 50): Promise<EvalScorecardSummary[]> {
    const rows = await db
        .selectFrom('eval_scorecards')
        .select(['id', 'label', 'generated_at', 'atlas_version', 'source', 'totals'])
        .orderBy('generated_at', 'desc')
        .orderBy('created_at', 'desc')
        .limit(limit)
        .execute();
    return rows.map((r) => ({ ...r, generated_at: r.generated_at.toISOString(), totals: r.totals as EvalTotals }));
}

export async function getScorecard(id: string): Promise<EvalScorecard | null> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    const r = await db
        .selectFrom('eval_scorecards')
        .select(['id', 'label', 'generated_at', 'atlas_version', 'source', 'totals', 'agents', 'runs', 'versions'])
        .where('id', '=', id)
        .executeTakeFirst();
    if (!r) return null;
    return {
        ...r,
        generated_at: r.generated_at.toISOString(),
        totals: r.totals as EvalTotals,
        agents: r.agents as AgentScore[],
        runs: r.runs as EvalRunRow[],
        versions: r.versions as Record<string, EvalAgentVersions>,
    };
}
