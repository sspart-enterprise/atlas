import { db } from '../db/kysely-client.js';
import { claimTick } from './cluster-lock.js';
import { remindersService } from './reminders.js';
import { flushDeferredExternal } from './external-notifications.js';
import { refreshExpiring as refreshExpiringAppTokens } from './github-app-tokens.js';
import { externalLinks } from './external-links.js';
import { githubIssuesSync } from './github-issues-sync.js';
import { gitlabIssuesSync } from './gitlab-issues-sync.js';
import { jiraSync } from './jira-sync.js';
import { asanaSync } from './asana-sync.js';
import { linearSync } from './linear-sync.js';
import { azdoSync } from './azdo-sync.js';
import { checkBudgetAlerts } from './budgets.js';
import { checkInIfDue } from './license.js';
import { onStepFinished, reconcileWorkflowRuns, tickWorkflowDispatch } from './workflow-engine.js';
import type { TrackerBridge } from './tracker-common.js';
import { pruneSamlCache } from './saml-cache.js';
import { tickConfigRepo } from './config-repo.js';
import { indexRunTranscript } from './transcript-search.js';

// Single clock-driven poller. One setInterval ticks every minute on every
// replica; the first replica to claim the minute (`runScheduledTick`) runs,
// in order: the stuck-run watchdog, due reminders, the quiet-hours flush of
// held outward sends, GitHub App token
// pre-warm, the workflow-run reconcile sweep, PR-state sync, the tracker
// bridges (Jira, GitHub Issues), workflow dispatch, and the daily licence check-in (which no-ops
// until a day has passed since its last attempt).
//
// ADR 0014 — agents no longer have schedules or queues. Workflows do: the
// engine starts runs for `item_ready` workflows whenever a ready item waits
// and for `schedule` workflows when their cron fires. Consecutive steps of a
// workflow run never wait for this tick — the engine chains them directly;
// the tick only starts new runs, and even that is the fallback: queueing a
// Task, a Task turning Ready or Done, End and stop each kick a dispatch pass
// straight away (`kickWorkflowDispatch`).
//
// Logging posture: silent on uninteresting ticks.

const POLL_INTERVAL_MS = 60_000;

function schedLog(msg: string): void {
    const lvl = (process.env['ATLAS_LOG_LEVEL'] ?? 'info').toLowerCase();
    if (lvl === 'debug' || lvl === 'trace') console.log(msg);
}

let pollerHandle: NodeJS.Timeout | null = null;
let alignHandle: NodeJS.Timeout | null = null;

/** One pass of the poll loop. Exported for tests. */
export async function tickAgentScheduler(): Promise<void> {
    const now = new Date();

    // F-001 — a run still in_progress 30 minutes after start with zero
    // output means the CLI never streamed anything (subprocess died
    // silently, network broken, postgres bounce dropped the handle).
    await runJob('stuck-run-watchdog', async () => {
        const swept = await sweepStuckRuns();
        return ifAny(swept, `errored ${swept} stuck run(s)`);
    });

    await runJob('reminders', async () => {
        const fired = await remindersService.fireDueReminders(now);
        return ifAny(fired, `fired ${fired} reminder(s)`);
    });

    // After reminders, so a reminder that fires the minute quiet hours end
    // goes out in this same pass alongside the backlog.
    await runJob('quiet-hours', async () => {
        const flushed = await flushDeferredExternal(now);
        return ifAny(flushed, `sent ${flushed} held notification(s)`);
    });

    // Pre-warm GitHub App installation tokens within 15 minutes of expiry so
    // push/PR latency at the token lookup stays near zero.
    await runJob('github-app-tokens', async () => {
        const { refreshed, errors } = await refreshExpiringAppTokens(now.getTime());
        return ifAny(refreshed + errors, `refreshed=${refreshed} errors=${errors}`);
    });

    await runJob('workflow-reconcile', async () => {
        const parked = await reconcileWorkflowRuns(now);
        return ifAny(parked, `parked ${parked} orphaned workflow run(s)`);
    });

    await runJob('pr-state', async () => {
        await externalLinks.syncReviewedTaskPrs();
        return null;
    });

    // Before dispatch, so a Task a tracker bridge just queued starts this tick.
    await runJob('trackers', async () => {
        for (const t of [jiraSync, githubIssuesSync, gitlabIssuesSync, linearSync, asanaSync, azdoSync] satisfies TrackerBridge[]) {
            try {
                await t.tick(now);
            } catch {
                // Each tick records its own failures; one tracker never stops the other.
            }
        }
        return null;
    });

    await runJob('workflow-dispatch', async () => {
        const started = await tickWorkflowDispatch(now);
        return ifAny(started, `started ${started} workflow run(s)`);
    });

    await runJob('budgets', async () => {
        const sent = await checkBudgetAlerts(now);
        return ifAny(sent, `sent ${sent} budget alert(s)`);
    });

    await runJob('saml-cache', async () => {
        const n = await pruneSamlCache();
        return ifAny(n, `pruned ${n} SAML cache row(s)`);
    });

    // Late: a push to a slow git host never delays this minute's run work.
    await runJob('config-repo', () => tickConfigRepo(now));

    // Last, so a slow or unreachable portal never delays this minute's work.
    await runJob('license', async () => {
        const result = await checkInIfDue(now);
        return result === 'skipped' ? null : `check-in ${result}`;
    });
}

// Each job gets its own try so one failing job never costs the rest of the
// minute's work; a job returns the line worth logging, or null when the tick
// was uninteresting.
async function runJob(name: string, job: () => Promise<string | null>): Promise<void> {
    try {
        const line = await job();
        if (line) schedLog(`[${name}] ${line}`);
    } catch (err) {
        schedLog(`[${name}] tick failed: ${err instanceof Error ? err.message : String(err)}`);
    }
}

function ifAny(count: number, line: string): string | null {
    return count > 0 ? line : null;
}

// F-001 — stuck-run watchdog. Threshold is generous (30 min) because some
// agent runs legitimately take ~5-10 min; only "started long ago AND zero
// output" is a confident "stuck" signal. Returns the number of runs flipped
// to `error`.
export const STUCK_RUN_THRESHOLD_MS = 30 * 60 * 1000;

export async function sweepStuckRuns(): Promise<number> {
    const thresholdIso = new Date(Date.now() - STUCK_RUN_THRESHOLD_MS).toISOString();
    const stuck = await db
        .selectFrom('agent_runs')
        .select(['id'])
        .where('status', '=', 'in_progress')
        .where('started_at', '<', thresholdIso)
        .where('output_text', 'is', null)
        .execute();

    if (stuck.length === 0) return 0;

    const nowIso = new Date().toISOString();
    const outputText =
        '[watchdog] run stuck: no output_text in 30 minutes — subprocess presumed dead. ' +
        'Auto-erroring so the workflow can park it with the Owner.';
    for (const row of stuck) {
        const flipped = await db
            .updateTable('agent_runs')
            .set({ status: 'error', completed_at: nowIso, output_text: outputText })
            .where('id', '=', row.id)
            .where('status', '=', 'in_progress') // race-safe: only flip if still in_progress
            .executeTakeFirst();
        // This path never reaches errorRun, so report the step directly or
        // its workflow run would wait for a step that is already dead.
        if (flipped.numUpdatedRows === 0n) continue;
        await indexRunTranscript(row.id, outputText, null);
        await onStepFinished(row.id);
    }
    return stuck.length;
}

/**
 * The poller's tick: runs the jobs only when no replica has run them in the
 * last 50 s, so N replicas run each minute once.
 */
export async function runScheduledTick(): Promise<boolean> {
    if (!(await claimTick('minute', 50_000))) return false;
    await tickAgentScheduler();
    return true;
}

/**
 * Start the single clock-driven poller. First tick snaps to the next
 * wall-clock minute boundary so subsequent ticks land near :00 of each
 * minute (within scheduler/event-loop drift).
 */
export function startAgentSchedulerPoller(): void {
    stopAgentSchedulerPoller();

    const nowMs = Date.now();
    const nextMinuteMs = (Math.floor(nowMs / 60_000) + 1) * 60_000;
    const initialDelay = Math.max(0, nextMinuteMs - nowMs);

    const runTick = () => {
        runScheduledTick().catch((err) => {
            console.warn(`[agent-schedule] poll tick failed: ${(err as Error).message}`);
        });
    };

    schedLog(
        `[agent-schedule] poller started, first tick at ${new Date(nextMinuteMs).toISOString()} ` +
            `(then every ${POLL_INTERVAL_MS / 1000}s)`,
    );

    alignHandle = setTimeout(() => {
        runTick();
        pollerHandle = setInterval(runTick, POLL_INTERVAL_MS);
        pollerHandle.unref();
    }, initialDelay);
    alignHandle.unref();
}

export function stopAgentSchedulerPoller(): void {
    if (alignHandle) {
        clearTimeout(alignHandle);
        alignHandle = null;
    }
    if (pollerHandle) {
        clearInterval(pollerHandle);
        pollerHandle = null;
    }
}
