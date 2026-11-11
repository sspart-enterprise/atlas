import Knex from 'knex';
import { buildApp } from './server.js';
import { runSeed } from './db/seed.js';
import { startAgentSchedulerPoller } from './services/agent-schedule-registry.js';
import { backfillTranscriptSearch } from './services/transcript-search.js';
import { syncToolCatalog } from './services/tool-catalog-sync.js';
import { syncAgentDefaults } from './services/agent-defaults-sync.js';
import { sweepOrphanSetupTmpfiles } from './services/project-setup-runner.js';
import { parseCostFromOutput, runOutputRegistry } from './services/agent-runner.js';
import { asAgentCli } from '@atlas/shared';
import { onStepFinished } from './services/workflow-engine.js';
import knexConfig from './db/knex-config.js';
import { bootStep } from './utils/boot-errors.js';
import { startMcpHost, stopMcpHost, type IMcpHostHandle } from './plugins/mcp-host.js';
import { apiPort, assertTrialConfig } from './config.js';
import { assertMasterKey } from './services/crypto.js';
import { githubHost } from './services/github-host.js';
import { ensureSetupToken } from './services/setup.js';
import { initLicense, registerLicenseBus } from './services/license.js';
import { withBootLock } from './db/boot-lock.js';
import { liveReplicaIds, refreshLive, setReplicaState, startReplica, stopReplica } from './services/replica.js';
import { busBroadcast, onBus, startBus, stopBus } from './services/replica-bus.js';
import { closeAllStreams, registerSseBus } from './services/sse-streams.js';
import { registerStaticWeb } from './plugins/static-web.js';

const isDev = process.env['NODE_ENV'] !== 'production';

// Node 15+ terminates the process on an unhandled promise rejection by
// default. That's a sane production stance, but it means a single bad
// fire-and-forget task (e.g. a scheduler callback hitting a missing DB
// column during a migration window) takes the whole API down — which
// then surfaces as Vite proxy 500s on every web request, masking the
// actual cause. Log + continue is the right behaviour for this dev-tool
// runtime; the W8 baseline-drift incident is the canonical case.
process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? `${reason.stack ?? reason.message}` : String(reason);
    console.error(`[api] unhandled promise rejection (kept alive): ${msg}`);
});

// ATL-2 follow-up — failOrphanedRuns historically only ran as a
// bootStep, which meant a run that died mid-stream (CLI crash, agent
// exits without calling performer_done, etc.) would sit in_progress
// forever as long as the API stayed up. This timer fires the reaper on
// a fixed cadence so stranded runs get reclaimed without an API
// restart. Re-entry guard `orphanReaperRunning` prevents two fires from
// stomping each other if a cycle ever stretches past the interval.
//
// Two cadences:
//   • Tick interval = 60 s — how often the reaper *checks* for
//     stranded runs.
//   • Periodic cutoff = 30 min — runs younger than this are NEVER
//     reaped on a periodic tick, even if the in-memory registry says
//     the CLI is gone (the registry filter inside failOrphanedRuns
//     also protects them, but the cutoff is the second safety net).
//     Real Architect/QA Writer runs take 3-10 min; Coder runs can go
//     10-30 min. The 30 min floor is comfortably above those ceilings.
//
// Pre-2026-06-01 the cutoff was 60 s on the periodic path too — that
// killed ATL-4 / ATL-5 mid-stream when their Architect / QA Writer
// runs crossed the 60 s mark.
const ORPHAN_REAPER_INTERVAL_MS = 60_000;
const ORPHAN_REAPER_PERIODIC_CUTOFF_MS = 30 * 60_000;
const PROCESS_STARTED_AT = Date.now();
const SHUTDOWN_FORCE_EXIT_MS = 25_000;
let orphanReaperTimer: NodeJS.Timeout | null = null;
let orphanReaperRunning = false;

async function migrateLatest(): Promise<void> {
    const knex = Knex(knexConfig);
    try {
        const [batch, migrations] = await knex.migrate.latest();
        if ((migrations as string[]).length > 0) {
            console.log(`[db] applied batch ${batch}:`);
            for (const m of migrations as string[]) console.log(`  - ${m}`);
        }
    } finally {
        await knex.destroy();
    }
}

// W3 ship-readiness — orphaned-run cleanup. A crash-restart leaves any
// in-flight run stuck in 'queued' or 'in_progress' forever, which strands
// the underlying item in 'in_progress' and clogs the Queue UI. Mark any
// row whose run started > cutoffMs ago and is still non-terminal as
// 'error', append a note to output_text (no error_text column exists),
// and report each to the workflow engine, which parks its workflow run.
//
// Two call sites with different cutoffMs:
//   • Boot (`cutoffMs: 60_000`): runs once during bootStep. At boot the
//     in-memory `runOutputRegistry` is empty, so every in_progress row
//     is by definition stranded from a prior process; 60 s only
//     protects a row that was mid-insert during a graceful restart.
//   • Periodic (`cutoffMs: 30 * 60_000`): runs on a setInterval during
//     normal operation. Combined with the registry skip below, only
//     genuine zombies (Node thinks the child is alive when it isn't)
//     get reaped. A 30-minute floor is comfortably above the maximum
//     expected Architect/Coder run time so healthy long runs are safe.
//
// `runOutputRegistry` membership is the live-CLI signal. The registry
// is `.set(runId, '')` in spawnCli and `.delete(runId)` in BOTH the
// close-handler AND the error-handler — so a runId stays in the map
// iff the close/error path hasn't fired yet, i.e. the spawned child
// is still alive from this process's perspective. Skip any candidate
// orphan whose runId is in the registry; never kill a live run.
//
// Pre-2026-06-01 this function used a single 60 s cutoff and ran only
// at boot; making it periodic without the registry filter killed
// healthy 60-second-plus runs mid-stream (ATL-4, ATL-5 incident).
async function failOrphanedRuns(opts: { cutoffMs: number }): Promise<void> {
    try {
        const cutoff = new Date(Date.now() - opts.cutoffMs).toISOString();
        const knex = Knex(knexConfig);
        try {
            const candidates = await knex('agent_runs')
                .select('id as run_id')
                .whereIn('status', ['queued', 'in_progress'])
                .andWhere('started_at', '<', cutoff);

            // Never reap a run whose CLI is still alive in this process: the
            // close handler hasn't fired, and reaping would race completeRun.
            const orphans = candidates.filter((r) => !runOutputRegistry.has(r.run_id));
            if (candidates.length > orphans.length) {
                console.log(
                    `[api] orphan reaper: skipped ${candidates.length - orphans.length} run(s) still alive in registry`,
                );
            }
            if (orphans.length === 0) return;

            const orphanRunIds = orphans.map((r) => r.run_id);
            const result = await knex('agent_runs')
                .whereIn('id', orphanRunIds)
                .whereIn('status', ['queued', 'in_progress'])
                .update({
                    status: 'error',
                    output_text: knex.raw(
                        "COALESCE(output_text, '') || ?",
                        ['\n[ERROR] API restarted before run completed'],
                    ),
                    completed_at: new Date().toISOString(),
                });
            if (result > 0) {
                console.log(`[api] orphaned runs cleaned up: ${result}`);
            }
            // A dead run was still billed for every turn its last flush captured.
            const unpriced = await knex('agent_runs').select('id', 'cli', 'output_text').whereIn('id', orphanRunIds).whereNull('total_cost_usd');
            // One row that cannot be priced must not cost the batch its step reports below.
            for (const r of unpriced as Array<{ id: string; cli: string | null; output_text: string | null }>) {
                try {
                    const cost = parseCostFromOutput(r.output_text ?? '', asAgentCli(r.cli));
                    if (cost) await knex('agent_runs').where('id', r.id).update(cost);
                } catch (err) {
                    console.warn(`[api] orphan reaper: cost not recorded for ${r.id}: ${(err as Error).message}`);
                }
            }

            // ADR 0014 — the workflow engine owns the item, the worktree and
            // delivery. Reporting the dead step parks its workflow run with
            // the Owner (worktree kept, committed work intact); pushing or
            // deleting the shared worktree here would destroy other steps'
            // work.
            for (const runId of orphanRunIds) {
                await onStepFinished(runId).catch((err: unknown) => {
                    console.warn(`[api] orphan reaper: step report failed for ${runId}: ${(err as Error).message}`);
                });
            }
        } finally {
            await knex.destroy();
        }
    } catch (err) {
        console.warn(
            `[api] orphaned-run cleanup skipped: ${(err as Error).message}`,
        );
    }
}

async function main(): Promise<void> {
    // Before anything touches a stored secret: a missing or malformed key
    // fails the deploy here instead of on the first decrypt.
    await bootStep('ATLAS_MASTER_KEY check', async () => assertMasterKey());
    await bootStep('trial mode check', async () => assertTrialConfig());
    await bootStep('ATLAS_GITHUB_HOST check', async () => {
        githubHost();
    });
    // Migrations, seed and catalog syncs run on one replica at a time: a
    // second replica booting beside the first waits here, then finds the
    // work done.
    const bootKnex = Knex(knexConfig);
    try {
        await withBootLock(bootKnex, async () => {
            await bootStep('migration', migrateLatest);
            await bootStep('seed', runSeed);
            // Replace the migration's one-shot tool_catalog seed with a per-boot
            // re-sync from the canonical MCP tool list in services/tool-catalog-sync.ts.
            // Keeps the Settings → Allowed Tools matrix in sync with what MCP actually
            // exposes; updating that list is the only thing needed when MCP gains or
            // loses a tool.
            await bootStep('tool catalog sync', syncToolCatalog);
            // Reapply seeded prompts (only when prompt_version === 1, i.e. owner
            // hasn't edited). No generated mcp-config.json is needed: a FREEDOM run
            // inherits the Owner's user-level MCP config (Atlas + Atlassian +
            // Playwright + …), and an item-attached run is confined instead — Claude
            // by a strict, Atlas-only MCP config, Copilot by `--deny-tool` per server.
            // See `CLI_DIALECTS` in packages/shared/src/cli/dialects.ts.
            await bootStep('agent defaults sync', syncAgentDefaults);
            // Verify the stored licence (and seed ATLAS_LICENSE) before
            // the first request or tick reads the cached result.
            await bootStep('license', () => initLicense({ warn: (msg) => console.warn(msg) }));
        });
    } finally {
        await bootKnex.destroy();
    }
    await bootStep('replica', () => startReplica());
    onBus('replica.joined', () => {
        refreshLive().catch((err: unknown) => {
            console.warn(`[replica] refresh after a join failed: ${(err as Error).message}`);
        });
    });
    registerSseBus();
    registerLicenseBus();
    await bootStep('replica bus', startBus);
    busBroadcast({ t: 'replica.joined' });
    if (liveReplicaIds().length > 1) {
        console.warn('[replica] another API replica is alive. Running more than one replica is not supported yet.');
    }
    // Boot-time reap: every in_progress row is by definition a leftover
    // from a prior process (this process just started; the registry is
    // empty), so a 60 s cutoff is the right floor — only protects rows
    // mid-insert during a graceful restart.
    await bootStep('orphan run cleanup', () => failOrphanedRuns({ cutoffMs: 60_000 }));
    // 2026-06-22 — Terminal v1. CLI sessions whose PTY died with the
    // previous process get flipped to `paused` so the Resume affordance
    // is offered. See `failOrphanedCliSessions` for the rationale.
    //
    // Load-bearing ordering: this MUST run before `app.listen` binds the
    // HTTP/WS port. The sweep snapshots the in-memory SESSIONS map and
    // then queries DB for active rows; if a request handler raced in
    // between those two steps it'd insert a fresh active row that the
    // sweep would mistakenly flip to paused. We're still pre-bind here,
    // so no request can land yet.
    await bootStep('orphan cli session sweep', async () => {
        const { failOrphanedCliSessions } = await import('./services/cli-session-host.js');
        const n = await failOrphanedCliSessions();
        if (n > 0) console.log(`[api] orphan cli sessions flipped to paused: ${n}`);
    });
    // 2026-06-10 — Best-effort sweep of `atlas-setup-*.{ps1,sh}` files
    // older than 1 h in `os.tmpdir()`. Covers the case where the prior
    // process SIGKILL'd mid-setup and the `finally` unlink never ran,
    // leaving a tmpfile that has decrypted secrets inlined into its
    // body. See `services/project-setup-runner.ts`.
    await bootStep('orphan setup tmpfile sweep', () => sweepOrphanSetupTmpfiles().then(() => undefined));
    // Migrations may succeed against one DB and the runtime then point at a
    // different one if env vars drift between steps; ping confirms the
    // runtime can actually talk to the DB before the port is bound.
    await bootStep('db connectivity check', async () => {
        const knex = Knex(knexConfig);
        try {
            await knex.raw('select 1');
        } finally {
            await knex.destroy();
        }
    });

    // Use buildApp's default logger config (stdout + persistent log file via
    // Pino multi-target transport). Tests pass `logger: false` and bypass it.
    const server = await buildApp();
    // In the server image the API also serves the built web bundle.
    if (await registerStaticWeb(server)) server.log.info('[web] serving packages/web/dist on the API origin');
    // One-minute tick: stuck-run watchdog, reminders, token refresh, the
    // workflow reconcile sweep and workflow dispatch. A scheduled workflow
    // whose fire passed while the server was off starts on the first tick.
    startAgentSchedulerPoller();
    // Transcripts finished before migration 022 get their search rows in the
    // background: parsing megabytes per row would hold up boot.
    void (async () => {
        try {
            let total = 0;
            for (let more = true; more; ) {
                const page = await backfillTranscriptSearch();
                total += page.written;
                more = page.more;
            }
            server.log.info(`[transcript-search] backfilled ${total} transcripts`);
        } catch (err) {
            server.log.error({ err }, '[transcript-search] backfill failed');
        }
    })();

    // Periodic orphan-run reaper. Boot already ran `failOrphanedRuns`
    // once via bootStep above; this timer keeps it ticking so runs that
    // die mid-stream get reclaimed within ~1 minute even when the API
    // never restarts. `unref()` so the timer never blocks Node's exit
    // if the SIGINT/SIGTERM shutdown path is skipped.
    orphanReaperTimer = setInterval(() => {
        if (orphanReaperRunning) return;
        orphanReaperRunning = true;
        void (async () => {
            try {
                // A row that started before this process booted can't be one
                // of its runs, so it's reaped on the first tick instead of
                // waiting out the 30-min floor (the boot pass skips rows
                // under 60 s old — a step killed in its first minute by an
                // API restart would otherwise hold its workflow run for 30 min).
                const sinceBoot = Date.now() - PROCESS_STARTED_AT;
                await failOrphanedRuns({ cutoffMs: Math.min(ORPHAN_REAPER_PERIODIC_CUTOFF_MS, sinceBoot) });
            } finally {
                orphanReaperRunning = false;
            }
        })();
    }, ORPHAN_REAPER_INTERVAL_MS);
    orphanReaperTimer.unref();

    // Honor API_PORT env var so the E2E suite can spin a dedicated api on
    // :6001 alongside any dev :4001 instance. Defaults preserved for the
    // standard dev flow.
    //
    // Prefer API_PORT so dev/prod/E2E never fight over a shared PORT var.
    // Fall back to PORT for tools that only set the generic var.
    const PORT = apiPort();
    // ATLAS_BIND_HOST=0.0.0.0 in the container; loopback otherwise.
    const HOST = process.env['ATLAS_BIND_HOST'] ?? '127.0.0.1';

    // Graceful shutdown: stop the scheduler poller and close Fastify before
    // exit so SIGINT/SIGTERM doesn't leak the per-minute timer or leave the
    // PG pool draining mid-tick. Idempotent — both signals route here.
    let mcpHost: IMcpHostHandle | null = null;
    let shuttingDown = false;
    const shutdown = async (signal: string): Promise<void> => {
        if (shuttingDown) return;
        shuttingDown = true;
        server.log.info(`[api] ${signal} received — shutting down`);
        // The balancer stops routing here first. Later steps keep this order:
        // anything that still broadcasts runs before stopReplica, and the
        // MCP host and HTTP server close last.
        setReplicaState('draining');
        // A step that hangs (a dead database, a stuck socket) must not keep the process up.
        setTimeout(() => {
            server.log.error(`[api] shutdown did not finish in ${SHUTDOWN_FORCE_EXIT_MS / 1000} s; exiting`);
            process.exit(1);
        }, SHUTDOWN_FORCE_EXIT_MS).unref();
        try {
            const { stopAgentSchedulerPoller } = await import(
                './services/agent-schedule-registry.js'
            );
            stopAgentSchedulerPoller();
            if (orphanReaperTimer) {
                clearInterval(orphanReaperTimer);
                orphanReaperTimer = null;
            }
            // A database already gone must not keep the HTTP server open; the row then goes stale in 30 s.
            await stopReplica().catch((err: unknown) => {
                server.log.warn({ err }, '[replica] could not mark this replica stopped');
            });
            await stopBus().catch((err: unknown) => {
                server.log.warn({ err }, '[bus] could not close the bus connection');
            });
            await stopMcpHost(mcpHost);
            // Open SSE streams would hold server.close(); ended, browsers reconnect to another replica.
            closeAllStreams();
            await server.close();
        } catch (err) {
            server.log.error({ err }, '[api] error during shutdown');
        } finally {
            process.exit(0);
        }
    };
    process.on('SIGINT', () => {
        void shutdown('SIGINT');
    });
    process.on('SIGTERM', () => {
        void shutdown('SIGTERM');
    });

    try {
        await server.listen({ port: PORT, host: HOST });
        setReplicaState('ready');
        console.log(
            `\nAtlas API running at http://${HOST}:${PORT} (env: ${isDev ? 'dev' : 'prod'})\n`,
        );
        // A fresh install prints a one-time token for /setup.
        await ensureSetupToken({
            warn: (msg) => {
                server.log.warn(msg);
                console.warn(msg);
            },
        });
        // Start the fixed-port MCP HTTP listener AFTER the API is up so the
        // first request the MCP forwards to apiBase actually has somewhere
        // to land. First-boot-wins: if another stack already owns :4500 the
        // host returns null and this instance runs API-only.
        mcpHost = await startMcpHost({
            apiBase: `http://127.0.0.1:${PORT}`,
            log: server.log,
        });
    } catch (err) {
        server.log.error(err);
        process.exit(1);
    }
}

try {
    await main();
} catch (err) {
    const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
    console.error(`[boot] startup failed, refusing to start:\n${msg}`);
    process.exit(1);
}
