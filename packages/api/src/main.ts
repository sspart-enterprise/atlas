import Knex from 'knex';
import { buildApp } from './server.js';
import { runSeed } from './db/seed.js';
import { startAgentSchedulerPoller } from './services/agent-schedule-registry.js';
import { startLogSinkDrain, stopLogSinkDrain } from './services/log-sink-drain.js';
import { startTelegramInbound, stopTelegramInbound } from './services/assistant/telegram-inbound.js';
import { startSlackInbound, stopSlackInbound } from './services/assistant/slack.js';
import { backfillTranscriptSearch } from './services/transcript-search.js';
import { syncToolCatalog } from './services/tool-catalog-sync.js';
import { syncAgentDefaults } from './services/agent-defaults-sync.js';
import { sweepOrphanSetupTmpfiles } from './services/project-setup-runner.js';
import { reapOwnZombies, reapRunsOf, reapUnownedRuns } from './services/orphan-runs.js';
import knexConfig from './db/knex-config.js';
import { bootStep } from './utils/boot-errors.js';
import { startMcpHost, stopMcpHost, type IMcpHostHandle } from './plugins/mcp-host.js';
import { apiPort, assertTrialConfig } from './config.js';
import { assertMasterKey } from './services/crypto.js';
import { githubHost } from './services/github-host.js';
import { assertGitHostsConfig } from './services/git-providers/gitlab.js';
import { ensureSetupToken } from './services/setup.js';
import { initLicense, registerLicenseBus } from './services/license.js';
import { withBootLock } from './db/boot-lock.js';
import { refreshLive, replicaHooks, setReplicaState, startReplica, stopReplica } from './services/replica.js';
import { busBroadcast, onBus, startBus, stopBus } from './services/replica-bus.js';
import { closeAllStreams, registerSseBus } from './services/sse-streams.js';
import { closeRunnerSockets, registerRunnerBus } from './services/runner-rpc.js';
import { closeAllViewers, registerTerminalBus } from './services/terminal-relay.js';
import { registerStaticWeb } from './plugins/static-web.js';
import { backgroundWorkSettled } from './services/workflow-engine.js';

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

// Orphan-run reaper (services/orphan-runs.ts). A crash-restart used to leave
// in-flight runs `queued`/`in_progress` forever, stranding their item; ATL-2
// added a periodic pass so a run that died mid-stream (CLI crash, no
// performer_done) is reclaimed without an API restart. Each run now carries
// the replica driving it, so:
//   • A dead replica's runs (including this install's previous process) are
//     reaped by whichever replica claims its row, at any age — see the dead
//     hook registered before `startReplica`.
//   • Periodic, every 60 s: this replica's own runs older than 30 min whose
//     CLI is no longer in `runOutputRegistry` (set at spawn, deleted on close
//     and on error). Real Architect/QA Writer runs take 3-10 min, Coder runs
//     10-30 min; the 30 min floor is the second safety net behind the registry.
//     Pre-2026-06-01 the periodic cutoff was 60 s and had no registry filter —
//     that killed ATL-4 / ATL-5 mid-stream.
//   • Boot, once: rows with no replica id (written before migration 023)
//     older than 60 s, only while this replica is alone.
// Re-entry guard `orphanReaperRunning` keeps two fires from overlapping.
const ORPHAN_REAPER_INTERVAL_MS = 60_000;
const ORPHAN_REAPER_PERIODIC_CUTOFF_MS = 30 * 60_000;
const SHUTDOWN_FORCE_EXIT_MS = 25_000;
/** The share of it For-each begins and stopped-child pushes get to settle. */
const SHUTDOWN_BACKGROUND_MS = 10_000;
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

async function main(): Promise<void> {
    // Before anything touches a stored secret: a missing or malformed key
    // fails the deploy here instead of on the first decrypt.
    await bootStep('ATLAS_MASTER_KEY check', async () => assertMasterKey());
    await bootStep('trial mode check', async () => assertTrialConfig());
    await bootStep('ATLAS_GITHUB_HOST check', async () => {
        githubHost();
    });
    await bootStep('ATLAS_GITLAB_HOST / ATLAS_BITBUCKET_DC_HOST check', async () => assertGitHostsConfig());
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
    // Before the first beat, which may claim a dead replica (this install's
    // previous process included): a hook registered later would miss it.
    // Dead hooks run in order. Releasing its runners must come before reaping its
    // runs, so a reaped step's retry never picks a runner only the dead replica held.
    registerRunnerBus();
    replicaHooks.dead.push(async (dead) => {
        await reapRunsOf(dead);
    });
    await bootStep('replica', () => startReplica());
    onBus('replica.joined', () => {
        refreshLive().catch((err: unknown) => {
            console.warn(`[replica] refresh after a join failed: ${(err as Error).message}`);
        });
    });
    registerSseBus();
    registerTerminalBus();
    registerLicenseBus();
    await bootStep('replica bus', startBus);
    busBroadcast({ t: 'replica.joined' });
    busBroadcast({ t: 'license' });
    // Boot-time reap of rows that carry no replica id (written before
    // migration 023): nobody can be driving them only if this replica is
    // alone. Runs a previous process owned are its dead hook's, not this step's.
    await bootStep('orphan run cleanup', async () => {
        await reapUnownedRuns(60_000).catch((err: unknown) => {
            console.warn(`[api] orphaned-run cleanup skipped: ${(err as Error).message}`);
        });
    });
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
    // Every 5 s, on every replica: each sink drains under its own advisory lock (ADR 0045).
    startLogSinkDrain();
    // Atlas Assistant over each person's Telegram bot; one replica polls per window (ADR 0050).
    startTelegramInbound(server.log);
    startSlackInbound(server.log);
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

    orphanReaperTimer = setInterval(() => {
        if (orphanReaperRunning) return;
        orphanReaperRunning = true;
        reapOwnZombies(ORPHAN_REAPER_PERIODIC_CUTOFF_MS)
            .catch((err: unknown) => {
                console.warn(`[api] orphaned-run cleanup skipped: ${(err as Error).message}`);
            })
            .finally(() => {
                orphanReaperRunning = false;
            });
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
        // The balancer stops routing here first. Then: terminal viewers, runner
        // sockets, SSE streams, the HTTP server (in-flight requests finish),
        // the replica row, the bus, the MCP host. Anything that still
        // broadcasts runs before stopReplica and stopBus.
        setReplicaState('draining');
        // First: no new batch starts. One in flight is not awaited; its rows stay queued until accepted (F10).
        stopLogSinkDrain();
        stopTelegramInbound();
        stopSlackInbound();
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
            // Before the runner sockets and the bus close: the detach for a runner held elsewhere still travels.
            closeAllViewers('\r\n[atlas-terminal] this server is restarting; reconnecting\r\n');
            // Runners reconnect to a live replica; before stopReplica so the bus still carries the change.
            await closeRunnerSockets().catch((err: unknown) => {
                server.log.warn({ err }, '[runner] could not hand runners back');
            });
            // Open SSE streams would hold server.close(); ended, browsers reconnect to another replica.
            closeAllStreams();
            // Requests still in flight finish here, while the row and the bus are up:
            // their broadcasts still reach peers, and runs they start are still claimable.
            await server.close();
            // Work those requests and the ticks left running in the background (For-each
            // begins, stopped-child pushes), bounded so the force-exit above never fires on it.
            if (!(await backgroundWorkSettled(SHUTDOWN_BACKGROUND_MS))) {
                server.log.warn(`[workflow] background work still running after ${SHUTDOWN_BACKGROUND_MS / 1000} s; exiting without it`);
            }
            // A database already gone must not hold up the exit; the row then goes stale in 30 s.
            await stopReplica().catch((err: unknown) => {
                server.log.warn({ err }, '[replica] could not mark this replica stopped');
            });
            await stopBus().catch((err: unknown) => {
                server.log.warn({ err }, '[bus] could not close the bus connection');
            });
            await stopMcpHost(mcpHost);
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
