// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Config repo (ADR 0056): the server's configuration, committed to a git repo
// an org admin picks, so moving the server (cloud, on-prem, another host) is a
// restore instead of a rebuild.
//
//   manifest.json          format, Atlas and schema version, master-key fingerprint
//                          (no timestamp: an unchanged config is an unchanged tree; the commit dates it)
//   tables/<table>.json    the table's rows as Postgres serialises them, by primary key
//
// Secrets travel as the ciphertext the database already holds, so only a
// server with the same ATLAS_MASTER_KEY can use them; the fingerprint lets a
// restore refuse a wrong key before it writes anything. Runtime data (Tasks,
// runs, transcripts, audit, sessions, memory) stays out.
//
// No checkout is kept: each backup or restore fetches into a fresh temp dir
// and removes it, so any replica can run it.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import { z } from 'zod';
import { RepoNameSchema, type IConfigRepo, type UpdateConfigRepoSchema } from '@atlas/shared';
import { db } from '../db/kysely-client.js';
import { ApiError } from '../utils/errors.js';
import { getAbout } from './about.js';
import { writeAudit } from './audit.js';
import { tryWithAdvisoryLock } from './cluster-lock.js';
import { deriveSubkey } from './crypto.js';
import { credentialsService } from './credentials.js';
import { buildGitAuth, cleanupGitConfig } from './git-credentials.js';
import { assertCredentialFitsUrl } from './git-providers/provider-id.js';
import { gitInvokeEnv } from './git-env.js';
import { rescheduleWorkflows } from './workflows.js';

const execFileP = promisify(execFile);

/** Bump when the layout changes in a way an older Atlas can't read. */
const FORMAT = 1;
const LOCK = 'config-repo';

/**
 * The configuration tables, in foreign-key order (a restore writes them in
 * this order), with the columns left out: ones that change on their own
 * (sync stamps, last-seen times, cached tokens) and would make every backup a
 * new commit, or that belong to this server only.
 */
const TABLES: { name: string; omit?: string[] }[] = [
    {
        name: 'org_settings',
        omit: [
            'updated_at',
            'config_repo_url',
            'config_repo_credential_id',
            'config_repo_branch',
            'config_repo_interval_minutes',
            'config_repo_last_sync_at',
            'config_repo_last_ok',
            'config_repo_last_message',
            'config_repo_last_commit',
            'config_repo_last_hash',
        ],
    },
    { name: 'users', omit: ['last_login_at', 'telegram_update_offset', 'jira_last_sync_at', 'jira_last_sync_ok', 'jira_last_sync_message', 'notify_last_test_ok'] },
    { name: 'teams' },
    { name: 'team_members' },
    { name: 'credentials', omit: ['last_used_at', 'updated_at'] },
    { name: 'environment_secrets' },
    { name: 'roles' },
    { name: 'cli_models' },
    { name: 'tool_catalog' },
    { name: 'guardrail_rules' },
    { name: 'guardrail_scripts' },
    { name: 'agents' },
    { name: 'agent_checklists' },
    { name: 'agent_templates' },
    { name: 'projects' },
    { name: 'project_members' },
    { name: 'project_repos', omit: ['clone_status'] },
    { name: 'project_guardrails' },
    { name: 'project_guardrail_scripts' },
    { name: 'project_env_vars' },
    { name: 'workflows', omit: ['next_run_at', 'last_run_at'] },
    { name: 'published_workflows' },
    { name: 'jira_sources' },
    { name: 'github_issue_sources', omit: ['last_sync_at', 'last_sync_ok', 'last_sync_message'] },
    { name: 'gitlab_issue_sources', omit: ['last_sync_at', 'last_sync_ok', 'last_sync_message'] },
    { name: 'linear_sources', omit: ['last_sync_at', 'last_sync_ok', 'last_sync_message', 'watermark'] },
    { name: 'asana_sources', omit: ['last_sync_at', 'last_sync_ok', 'last_sync_message', 'watermark'] },
    { name: 'azdo_sources', omit: ['last_sync_at', 'last_sync_ok', 'last_sync_message', 'watermark'] },
    { name: 'budgets', omit: ['alerted_month', 'alerted_pct'] },
    { name: 'runners', omit: ['status', 'last_seen_at', 'connected_replica', 'connected_instance', 'capabilities'] },
    { name: 'user_git_identities' },
    { name: 'scim_tokens', omit: ['last_used_at'] },
    { name: 'log_sinks', omit: ['last_delivered_at', 'last_error', 'last_error_at'] },
];

/**
 * `projects.default_workflow_id` points at a workflow, which points back at
 * its project: projects go in without it and get it once workflows exist.
 */
const DEFERRED: Record<string, string[]> = { projects: ['default_workflow_id'] };

const ManifestSchema = z.object({
    format_version: z.number().int().min(1).max(FORMAT),
    atlas_version: z.string(),
    schema_version: z.string().nullable(),
    key_fingerprint: z.string(),
});
type Manifest = z.infer<typeof ManifestSchema>;

type Row = Record<string, unknown>;

const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n';
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Which master key sealed the secrets, without saying anything about it. */
function keyFingerprint(): string {
    return createHash('sha256').update(deriveSubkey('config-repo-fingerprint')).digest('hex').slice(0, 16);
}

// ── Settings ────────────────────────────────────────────────────────────────

async function loadRow() {
    return db
        .selectFrom('org_settings')
        .select([
            'config_repo_url',
            'config_repo_credential_id',
            'config_repo_branch',
            'config_repo_interval_minutes',
            'config_repo_last_sync_at',
            'config_repo_last_ok',
            'config_repo_last_message',
            'config_repo_last_commit',
            'config_repo_last_hash',
        ])
        .where('id', '=', 1)
        .executeTakeFirstOrThrow();
}

export async function getConfigRepo(): Promise<IConfigRepo> {
    const row = await loadRow();
    return {
        repo_url: row.config_repo_url,
        credential_id: row.config_repo_credential_id,
        branch: row.config_repo_branch,
        interval_minutes: row.config_repo_interval_minutes,
        last_sync_at: row.config_repo_last_sync_at ? new Date(row.config_repo_last_sync_at).toISOString() : null,
        last_ok: row.config_repo_last_ok,
        last_message: row.config_repo_last_message,
        last_commit: row.config_repo_last_commit,
    };
}

export async function updateConfigRepo(
    input: z.infer<typeof UpdateConfigRepoSchema>,
    actor: { user_id: string; ip: string | null },
): Promise<IConfigRepo> {
    if (input.repo_url) {
        checkUrl(input.repo_url, input.credential_id);
        // Refuse a wrong credential now rather than at the first backup.
        if (input.credential_id) {
            const cred = await credentialsService.get(input.credential_id);
            if (!cred) throw new ApiError('validation_error', 'That service credential no longer exists', 400);
            assertCredentialFitsUrl(cred, input.repo_url);
        }
    }
    await db.transaction().execute(async (trx) => {
        await trx
            .updateTable('org_settings')
            .set({
                config_repo_url: input.repo_url,
                config_repo_credential_id: input.credential_id,
                config_repo_branch: input.branch,
                config_repo_interval_minutes: input.interval_minutes,
                // A new repo or branch hasn't had this config pushed yet.
                config_repo_last_hash: null,
                updated_at: new Date().toISOString(),
            })
            .where('id', '=', 1)
            .execute();
        await writeAudit(
            {
                user_id: actor.user_id,
                action: 'config_repo.update',
                target_type: 'org_settings',
                target_id: '1',
                detail: { repo_url: input.repo_url, branch: input.branch, interval_minutes: input.interval_minutes },
                ip: actor.ip,
            },
            trx,
        );
    });
    return getConfigRepo();
}

/** Tests and e2e back up to a local bare repo; a real server only talks https to a git host. */
const fileUrlsAllowed = () => process.env['ATLAS_CONFIG_REPO_ALLOW_FILE_URLS'] === '1';

function checkUrl(url: string, credentialId: string | null): void {
    if (url.startsWith('file://') && fileUrlsAllowed()) return;
    if (!/^https:\/\//i.test(url)) throw new ApiError('validation_error', 'The config repo URL must start with https://', 400);
    if (!credentialId) throw new ApiError('validation_error', 'Pick a service credential that can push to the config repo', 400);
}

async function recordSync(ok: boolean, message: string, extra: { commit?: string | null; hash?: string | null } = {}): Promise<void> {
    await db
        .updateTable('org_settings')
        .set({
            config_repo_last_sync_at: new Date().toISOString(),
            config_repo_last_ok: ok,
            config_repo_last_message: message.slice(0, 1_000),
            ...(extra.commit !== undefined ? { config_repo_last_commit: extra.commit } : {}),
            ...(extra.hash !== undefined ? { config_repo_last_hash: extra.hash } : {}),
        })
        .where('id', '=', 1)
        .execute();
}

// ── Git ─────────────────────────────────────────────────────────────────────

interface Remote {
    url: string;
    branch: string;
    configPath: string | null;
    redact: (s: string) => string;
}

async function withRemote<T>(fn: (remote: Remote, dir: string) => Promise<T>): Promise<T> {
    const row = await loadRow();
    if (!row.config_repo_url) throw new ApiError('validation_error', 'Set the config repo first', 400);
    checkUrl(row.config_repo_url, row.config_repo_credential_id);
    // Auth goes in a per-call http.extraheader (git-credentials.ts), never in the URL.
    const auth = row.config_repo_credential_id ? await buildGitAuth(row.config_repo_credential_id, row.config_repo_url) : null;
    if (row.config_repo_credential_id && !auth) {
        throw new ApiError('validation_error', 'The config repo credential was deleted; pick another', 400);
    }
    const token = auth?.token;
    const dir = await mkdtemp(join(tmpdir(), 'atlas-config-repo-'));
    try {
        return await fn(
            {
                url: row.config_repo_url,
                branch: row.config_repo_branch,
                configPath: auth?.configPath ?? null,
                redact: (s) => (token ? s.split(token).join('***') : s),
            },
            dir,
        );
    } finally {
        await rm(dir, { recursive: true, force: true });
        cleanupGitConfig(auth?.configDir ?? null);
    }
}

async function git(dir: string, remote: Remote, args: string[], network = false): Promise<string> {
    try {
        const { stdout } = await execFileP('git', args, {
            cwd: dir,
            env: gitInvokeEnv(network ? remote.configPath : null),
            maxBuffer: 64 * 1024 * 1024,
            windowsHide: true,
        });
        return stdout.trim();
    } catch (err) {
        const e = err as { stderr?: string; message: string };
        const text = remote.redact((e.stderr?.trim() || e.message).slice(0, 1_000));
        // Over the network it's the git host talking (not found, no access,
        // rejected push), not a fault in Atlas.
        if (network) throw new ApiError('upstream_unavailable', text, 502);
        throw new Error(text);
    }
}

/** Brings `dir` to the remote branch. False when the repo or branch is still empty. */
async function fetchBranch(dir: string, remote: Remote): Promise<boolean> {
    await git(dir, remote, ['init', '-q']);
    try {
        // `--` and the full ref keep a branch like `--upload-pack=…` from being read as an option.
        await git(dir, remote, ['fetch', '-q', '--depth', '1', '--', remote.url, `refs/heads/${remote.branch}`], true);
    } catch (err) {
        if (/couldn't find remote ref/i.test(errMsg(err))) return false;
        throw err;
    }
    await git(dir, remote, ['checkout', '-q', '-B', remote.branch, 'FETCH_HEAD']);
    return true;
}

// ── Export ──────────────────────────────────────────────────────────────────

async function primaryKey(table: string): Promise<string[]> {
    const { rows } = await sql<{ attname: string }>`
        SELECT a.attname FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = ${table}::regclass AND i.indisprimary
        ORDER BY array_position(i.indkey, a.attnum)`.execute(db);
    return rows.map((r) => r.attname);
}

/** Columns a restore may write: real, not generated, not dropped. */
async function writableColumns(table: string): Promise<Set<string>> {
    const { rows } = await sql<{ attname: string }>`
        SELECT attname FROM pg_attribute
        WHERE attrelid = ${table}::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''`.execute(db);
    return new Set(rows.map((r) => r.attname));
}

async function exportTable(t: { name: string; omit?: string[] }): Promise<Row[]> {
    const pk = await primaryKey(t.name);
    const omit = t.omit ?? [];
    const { rows } = await sql<{ row: Row }>`
        SELECT to_jsonb(t) - ${sql.val(omit)}::text[] AS row FROM ${sql.table(t.name)} t
        ORDER BY ${sql.join(pk.map((c) => sql.ref(`t.${c}`)))}`.execute(db);
    return rows.map(({ row }) => {
        // A GitHub App's installation token is minted again from its key on
        // first use; carrying the hourly token would make every backup a commit.
        if (t.name === 'credentials' && row['kind'] === 'github_app') {
            return { ...row, token_encrypted: null, expires_at: null };
        }
        return row;
    });
}

/** Every file of the repo, by path, and a hash of them all. */
async function exportConfig(): Promise<{ files: Map<string, string>; hash: string }> {
    const files = new Map<string, string>();
    for (const t of TABLES) files.set(`tables/${t.name}.json`, json(await exportTable(t)));
    const about = await getAbout();
    const manifest: Manifest = {
        format_version: FORMAT,
        atlas_version: about.version,
        schema_version: about.schema_version,
        key_fingerprint: keyFingerprint(),
    };
    files.set('manifest.json', json(manifest));
    const h = createHash('sha256');
    for (const [path, body] of files) h.update(path).update(body);
    return { files, hash: h.digest('hex') };
}

// ── Backup ──────────────────────────────────────────────────────────────────

/**
 * Commit and push the current configuration. Unless `force`, does nothing
 * when it matches what the last backup pushed.
 */
async function backupUnlocked(force: boolean, orgName: string): Promise<string> {
    if (!(await loadRow()).config_repo_url) throw new ApiError('validation_error', 'Set the config repo first', 400);
    const { files, hash } = await exportConfig();
    if (!force && hash === (await loadRow()).config_repo_last_hash) {
        // Recorded so the next check waits a full interval, and the page shows it ran.
        await recordSync(true, 'Up to date');
        return 'Up to date';
    }
    try {
        const message = await withRemote(async (remote, dir) => {
            await fetchBranch(dir, remote);
            // Replace the tree: a table this version no longer exports goes too.
            await rm(join(dir, 'tables'), { recursive: true, force: true });
            for (const [path, body] of files) {
                await mkdir(dirname(join(dir, path)), { recursive: true });
                await writeFile(join(dir, path), body);
            }
            await git(dir, remote, ['add', '-A']);
            if ((await git(dir, remote, ['status', '--porcelain'])) === '') {
                const head = await git(dir, remote, ['rev-parse', 'HEAD']);
                await recordSync(true, 'Up to date', { commit: head, hash });
                return 'Up to date';
            }
            await git(dir, remote, ['-c', `user.name=${orgName || 'Atlas'}`, '-c', 'user.email=atlas@localhost', 'commit', '-q', '-m', 'Back up Atlas configuration']);
            await git(dir, remote, ['push', '-q', remote.url, `HEAD:${remote.branch}`], true);
            const head = await git(dir, remote, ['rev-parse', 'HEAD']);
            const msg = `Backed up as ${head.slice(0, 7)}`;
            await recordSync(true, msg, { commit: head, hash });
            return msg;
        });
        return message;
    } catch (err) {
        await recordSync(false, errMsg(err));
        throw err;
    }
}

const busy = () => new ApiError('conflict', 'A config backup or restore is already running', 409);

async function orgName(): Promise<string> {
    return (await db.selectFrom('org_settings').select('org_name').where('id', '=', 1).executeTakeFirstOrThrow()).org_name;
}

/** Admin → Config repo → Back up now. */
export async function backupNow(actor: { user_id: string; ip: string | null }): Promise<IConfigRepo> {
    let message = '';
    const ran = await tryWithAdvisoryLock(LOCK, async () => {
        message = await backupUnlocked(true, await orgName());
    });
    if (!ran) throw busy();
    await writeAudit({ user_id: actor.user_id, action: 'config_repo.backup', target_type: 'org_settings', target_id: '1', detail: { message }, ip: actor.ip });
    return getConfigRepo();
}

/** The scheduler's minute tick: back up once per interval, and only if something changed. */
export async function tickConfigRepo(now: Date = new Date()): Promise<string | null> {
    const row = await loadRow();
    if (!row.config_repo_url) return null;
    const last = row.config_repo_last_sync_at ? new Date(row.config_repo_last_sync_at).getTime() : 0;
    if (now.getTime() - last < row.config_repo_interval_minutes * 60_000) return null;
    let message: string | null = null;
    await tryWithAdvisoryLock(LOCK, async () => {
        message = await backupUnlocked(false, await orgName());
    });
    return message === 'Up to date' ? null : message;
}

// ── Restore ─────────────────────────────────────────────────────────────────

async function readRepo(dir: string): Promise<{ manifest: Manifest; tables: Map<string, Row[]> }> {
    let manifest: Manifest;
    try {
        manifest = ManifestSchema.parse(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')));
    } catch {
        throw new ApiError('validation_error', 'The config repo has no Atlas backup Atlas can read (manifest.json)', 400);
    }
    const tables = new Map<string, Row[]>();
    for (const t of TABLES) {
        const body = await readFile(join(dir, 'tables', `${t.name}.json`), 'utf8').catch(() => null);
        if (body === null) continue; // a table an older Atlas didn't back up
        const rows = z.array(z.record(z.string(), z.unknown())).safeParse(JSON.parse(body));
        if (!rows.success) throw new ApiError('validation_error', `tables/${t.name}.json is not a list of rows`, 400);
        tables.set(t.name, rows.data);
    }
    return { manifest, tables };
}

async function checkManifest(manifest: Manifest): Promise<void> {
    if (manifest.key_fingerprint !== keyFingerprint()) {
        throw new ApiError(
            'validation_error',
            'This backup was sealed under a different ATLAS_MASTER_KEY. Start this server with the old server\'s key, then restore again.',
            400,
        );
    }
    const local = (await getAbout()).schema_version;
    if (manifest.schema_version && local && manifest.schema_version > local) {
        throw new ApiError('validation_error', `This backup is from a newer Atlas (${manifest.atlas_version}). Upgrade this server first.`, 400);
    }
}

type Trx = Parameters<Parameters<ReturnType<typeof db.transaction>['execute']>[0]>[0];

/** Insert or update `rows` by primary key; rows this server has and the backup doesn't are kept. */
async function upsert(trx: Trx, table: string, rows: Row[], skip: string[] = []): Promise<void> {
    if (rows.length === 0) return;
    const writable = await writableColumns(table);
    const pk = await primaryKey(table);
    // Only real columns: the file came from outside, and an older backup may lack newer ones (they keep their defaults).
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => writable.has(c) && !skip.includes(c));
    const rest = cols.filter((c) => !pk.includes(c));
    const ids = (names: string[]) => sql.join(names.map((c) => sql.id(c)));
    await sql`
        INSERT INTO ${sql.table(table)} (${ids(cols)}) OVERRIDING SYSTEM VALUE
        SELECT ${ids(cols)} FROM jsonb_populate_recordset(NULL::${sql.table(table)}, ${JSON.stringify(rows)}::jsonb)
        ON CONFLICT (${ids(pk)}) DO ${rest.length > 0 ? sql`UPDATE SET ${sql.join(rest.map((c) => sql`${sql.id(c)} = EXCLUDED.${sql.id(c)}`))}` : sql`NOTHING`}`.execute(trx);
    // An identity or serial id must carry on after the restored rows.
    for (const c of pk) {
        const { rows: seq } = await sql<{ seq: string | null }>`SELECT pg_get_serial_sequence(${table}, ${c}) AS seq`.execute(trx);
        if (!seq[0]?.seq) continue;
        await sql`SELECT setval(${seq[0].seq}, (SELECT coalesce(max(${sql.id(c)}), 0) + 1 FROM ${sql.table(table)}), false)`.execute(trx);
    }
}

/** Set `cols` on rows that already exist (a column left out of the first pass). */
async function fill(trx: Trx, table: string, rows: Row[], cols: string[]): Promise<void> {
    if (rows.length === 0) return;
    await sql`
        UPDATE ${sql.table(table)} t SET ${sql.join(cols.map((c) => sql`${sql.id(c)} = r.${sql.id(c)}`))}
        FROM jsonb_populate_recordset(NULL::${sql.table(table)}, ${JSON.stringify(rows)}::jsonb) r
        WHERE t.id = r.id`.execute(trx);
}

async function restoreTables(tables: Map<string, Row[]>): Promise<number> {
    // A repo name becomes a folder under each run's workspace: one from outside must not climb out of it.
    const unsafe = (tables.get('project_repos') ?? []).find((r) => !RepoNameSchema.safeParse(r['name']).success);
    if (unsafe) throw new ApiError('validation_error', 'The backup has a repo whose name is not a safe folder name', 400);
    let count = 0;
    await db.transaction().execute(async (trx) => {
        // The person who set this server up shares an email with someone in
        // the backup but not their id: step that account aside (renamed,
        // deactivated) rather than delete it, since audit rows keep it.
        const users = tables.get('users') ?? [];
        for (const u of users) {
            if (typeof u['email'] !== 'string' || typeof u['id'] !== 'string') continue;
            await trx
                .updateTable('users')
                .set((eb) => ({ email: sql<string>`'replaced+' || ${eb.ref('id')} || '@atlas.invalid'`, status: 'deactivated' }))
                .where('email', '=', u['email'])
                .where('id', '!=', u['id'])
                .execute();
        }
        for (const t of TABLES) {
            const rows = tables.get(t.name);
            if (!rows) continue;
            await upsert(trx, t.name, rows, DEFERRED[t.name]);
            count += rows.length;
        }
        for (const [table, cols] of Object.entries(DEFERRED)) await fill(trx, table, tables.get(table) ?? [], cols);
    });
    return count;
}

/** Admin → Config repo → Restore: write the backup over this server's configuration. */
export async function restoreNow(actor: { user_id: string; ip: string | null }): Promise<{ message: string }> {
    if (!(await loadRow()).config_repo_url) throw new ApiError('validation_error', 'Set the config repo first', 400);
    let message = '';
    const ran = await tryWithAdvisoryLock(LOCK, async () => {
        try {
            message = await withRemote(async (remote, dir) => {
                if (!(await fetchBranch(dir, remote))) {
                    throw new ApiError('validation_error', `The config repo has no ${remote.branch} branch to restore from`, 400);
                }
                const { manifest, tables } = await readRepo(dir);
                await checkManifest(manifest);
                const count = await restoreTables(tables);
                const [head, date] = (await git(dir, remote, ['log', '-1', '--format=%H %cI'])).split(' ');
                return `Restored ${count} rows from ${head!.slice(0, 7)} (backed up ${date})`;
            });
        } catch (err) {
            await recordSync(false, errMsg(err));
            throw err;
        }
        // Run times were left out of the backup; time each schedule again on this server's clock.
        const tz = (await db.selectFrom('org_settings').select('scheduling_timezone').where('id', '=', 1).executeTakeFirstOrThrow()).scheduling_timezone;
        await rescheduleWorkflows(tz);
        // The next backup pushes this server's view, even if nothing changes.
        await recordSync(true, message, { hash: null });
    });
    if (!ran) throw busy();
    await writeAudit({ user_id: actor.user_id, action: 'config_repo.restore', target_type: 'org_settings', target_id: '1', detail: { message }, ip: actor.ip });
    return { message };
}
