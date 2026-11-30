import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'util';
import { writeFileSync, mkdirSync, existsSync, createWriteStream, rmSync, linkSync, copyFileSync } from 'node:fs';
import { resolve, join, dirname, delimiter } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { fakeGithubGitEnv } from './helpers/fake-github.js';
import { E2E_RECIPIENT, sql } from './helpers/db.js';

const execFileP = promisify(execFile);
// Playwright loads globalSetup as ESM in 1.40+; __dirname isn't
// defined unless we recompute from import.meta.url.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// E2E global setup. Owns the dedicated `atlas_e2e` Postgres DB +
// spawns api on :6001 + web on :6000. Tear-down lives in
// `global-teardown.ts`; the two share state via a tiny PID file
// (`e2e-logs/pids.json`) which records both child PIDs + the windows
// shell flag so teardown can SIGTERM / taskkill the right tree.
//
// Prereq: `docker compose up -d atlas-postgres` (the same instance
// the dev stack uses — we just create another database inside it, and
// reach it on host port 5500).

const E2E_DB = 'atlas_e2e';
// The dev postgres container (docker compose `atlas-postgres`, host port 5500).
const dbUrl = (dbName: string) => `postgres://atlas:atlas@localhost:5500/${dbName}`;
const API_PORT = 6001;
// 2026-06-23 — moved off 6000 (X11 server port) because it sits on the
// WHATWG "bad ports" blocklist. Node's undici-backed fetch refuses it
// (`bad port` error) and bundled Chromium blocks it as ERR_UNSAFE_PORT,
// so both the global-setup HTTP probe AND the actual test browser
// navigation would otherwise fail before any spec runs.
const WEB_PORT = 6010;
// The API's MCP listener. Off its 4500 default so it never meets a dev stack's
// (first boot wins there, and the loser runs with no MCP at all).
export const E2E_MCP_URL = 'http://127.0.0.1:6011/mcp';
const REPO_ROOT = resolve(__dirname, '..');
// The API under test gets its own data dir, so it never touches the
// developer's real ~/.config/Atlas.
const E2E_DATA_DIR = join(REPO_ROOT, 'e2e-logs', 'data');
// settings-notifications.spec.ts runs a fake Telegram Bot API here.
const FAKE_TELEGRAM_PORT = 6091;
// github-issues-bridge.spec.ts runs a fake GitHub REST API here.
const FAKE_GITHUB_API_PORT = 6092;
// gitlab-delivery.spec.ts runs a fake GitLab REST API (v4) here.
const FAKE_GITLAB_API_PORT = 6093;
// 6094 is push-delivery.spec.ts's push service. bitbucket-delivery.spec.ts runs
// fake Bitbucket Cloud (REST 2.0) and Data Center (REST 1.0) APIs here.
const FAKE_BITBUCKET_API_PORT = 6095;
const FAKE_BITBUCKET_DC_API_PORT = 6096;
// linear-bridge.spec.ts runs a fake Linear GraphQL API here.
const FAKE_LINEAR_API_PORT = 6090;
// asana-bridge.spec.ts runs a fake Asana REST API here.
const FAKE_ASANA_API_PORT = 6088;
// azdo-bridge.spec.ts runs a fake Azure DevOps REST API here.
const FAKE_AZDO_API_PORT = 6087;
// chat.spec.ts runs a fake OpenAI-compatible model here; the assistant reaches it as Ollama (ADR 0050).
const FAKE_LLM_PORT = 6089;
// The other fakes listen in the specs (e2e/helpers/api.ts): 6097 SAML IdP,
// 6098 log webhook receiver, 6099 syslog receiver.
const LOG_DIR = join(REPO_ROOT, 'e2e-logs');
const PID_FILE = join(LOG_DIR, 'pids.json');
// flows/push-delivery.spec.ts runs a local HTTPS push service: web-push only
// speaks HTTPS, so the API trusts this throwaway self-signed cert (and nothing
// else changes — NODE_EXTRA_CA_CERTS adds to the system CAs).
const PUSH_TLS_DIR = join(LOG_DIR, 'push-tls');
// Atlas Enterprise P0: every API route needs a session. The stack boots with
// a fixed, obviously-fake master key; global setup completes /setup as the
// break-glass admin and saves the session for every spec (playwright.config
// `use.storageState`). Browser writes must carry this origin.
export const E2E_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
export const E2E_MASTER_KEY = Buffer.from('e2e-master-key-for-atlas-e2e-run').toString('base64');
export const E2E_ADMIN = { email: 'admin@e2e.atlas', display_name: 'E2E Admin', password: 'e2e-admin-password' };
export const E2E_AUTH_STATE = join(LOG_DIR, 'auth.json');

export async function dropAndCreateDb(dbName = E2E_DB): Promise<void> {
    // atlas user owns the cluster — we connect to `postgres` and
    // recreate the e2e DB to guarantee a clean slate. FORCE detaches
    // any open connections (a previous flaky run might have left
    // some open).
    const psql = async (sql: string) => {
        await execFileP(
            'docker',
            ['exec', 'atlas-postgres', 'psql', '-U', 'atlas', '-d', 'postgres', '-c', sql],
            { maxBuffer: 4 * 1024 * 1024 },
        );
    };
    try {
        await psql(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE);`);
    } catch {
        // Older PG without FORCE — fall through; CREATE will fail
        // loudly if the DB is still attached, which is what we want.
    }
    await psql(`CREATE DATABASE ${dbName};`);
}

export async function migrate(dbName = E2E_DB): Promise<void> {
    // Reuse the api's run-migrations.ts. DATABASE_URL points at
    // the e2e DB; everything else inherits.
    const url = dbUrl(dbName);
    await execFileP(
        'pnpm',
        ['--filter', '@atlas/api', 'exec', 'tsx', 'src/db/run-migrations.ts', 'latest'],
        {
            cwd: REPO_ROOT,
            env: { ...process.env, DATABASE_URL: url },
            maxBuffer: 8 * 1024 * 1024,
            shell: process.platform === 'win32',
        },
    );
}

export async function seed(dbName = E2E_DB, fixtureDir?: string): Promise<void> {
    // Run the small `e2e/fixtures/run-seed.ts` wrapper which imports
    // `runSeed()` from the api module. Inline `tsx -e` shell-quoting
    // is unreliable on Windows; a dedicated file is cleaner.
    const url = dbUrl(dbName);
    await execFileP(
        'pnpm',
        ['exec', 'tsx', 'e2e/fixtures/run-seed.ts'],
        {
            cwd: REPO_ROOT,
            env: { ...process.env, DATABASE_URL: url, ...(fixtureDir ? { E2E_FIXTURE_DIR: fixtureDir } : {}) },
            maxBuffer: 8 * 1024 * 1024,
            shell: process.platform === 'win32',
        },
    );
}

/**
 * Complete first-boot setup through the /setup stepper in a browser (the
 * golden path's G2), with the token the API printed to its log, and save the
 * admin's session as the suite's storage state.
 */
async function bootstrapAdmin(apiLog: string): Promise<void> {
    const { readFileSync } = await import('node:fs');
    const deadline = Date.now() + 60_000;
    let token: string | undefined;
    while (!token && Date.now() < deadline) {
        token = /setup token: (\S+)/.exec(existsSync(apiLog) ? readFileSync(apiLog, 'utf8') : '')?.[1];
        if (!token) await new Promise((r) => setTimeout(r, 250));
    }
    if (!token) throw new Error(`[e2e] the API never printed a setup token (see ${apiLog})`);
    const browser = await chromium.launch();
    let cookie: string | undefined;
    try {
        const page = await (await browser.newContext({ timezoneId: 'UTC' })).newPage();
        await page.goto(`${E2E_ORIGIN}/setup`);
        await page.getByLabel('Setup token').fill(token);
        await page.getByRole('button', { name: 'Next' }).click();
        await page.getByLabel('Email').fill(E2E_ADMIN.email);
        await page.getByLabel('Your name').fill(E2E_ADMIN.display_name);
        await page.getByLabel(/^Password/).fill(E2E_ADMIN.password);
        await page.getByRole('button', { name: 'Next' }).click();
        await page.getByRole('button', { name: 'Skip' }).click(); // licence
        await page.getByLabel('Organisation name').fill('E2E Org');
        await page.getByRole('button', { name: 'Finish setup' }).click();
        await page.waitForURL(`${E2E_ORIGIN}/`, { timeout: 30_000 });
        cookie = (await page.context().cookies()).find((c) => c.name === 'atlas_session')?.value;
    } finally {
        await browser.close();
    }
    if (!cookie) throw new Error('[e2e] the /setup stepper ended with no session cookie');
    writeFileSync(
        E2E_AUTH_STATE,
        JSON.stringify({
            cookies: [
                {
                    name: 'atlas_session',
                    value: cookie,
                    domain: '127.0.0.1',
                    path: '/',
                    expires: Math.floor(Date.now() / 1000) + 7 * 86_400,
                    httpOnly: true,
                    // Not Secure: Playwright's request fixture only sends a
                    // Secure cookie over https or to *.localhost, never to
                    // http://127.0.0.1, so every API call would be a 401.
                    secure: false,
                    sameSite: 'Lax',
                },
            ],
            origins: [],
        }),
    );
}

export async function waitForUrl(url: string, label: string, maxMs = 60_000): Promise<void> {
    const deadline = Date.now() + maxMs;
    let lastErr: unknown = null;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url);
            if (res.ok || res.status === 404) return;
        } catch (e) {
            lastErr = e;
        }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`[e2e] ${label} did not become ready at ${url}: ${String(lastErr).slice(0, 200)}`);
}

async function pushTls(): Promise<void> {
    mkdirSync(PUSH_TLS_DIR, { recursive: true });
    try {
        await execFileP('openssl', [
            'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
            '-keyout', join(PUSH_TLS_DIR, 'key.pem'), '-out', join(PUSH_TLS_DIR, 'cert.pem'),
            '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
        ]);
    } catch (err) {
        // eslint-disable-next-line no-console
        console.warn(`[e2e] no openssl: push-delivery.spec.ts will fail (${String(err).slice(0, 120)})`);
    }
}

/**
 * A second API for one spec (flows/workflow-setup-ai.spec.ts): its own port,
 * MCP port, DB, data dir and env file, AI on, and `extraPath` ahead of PATH
 * (a fake `claude`, so a real CLI is never reached).
 */
export interface ApiOptions {
    port: number;
    mcpPort?: number;
    dbName: string;
    aiEnabled: boolean;
    dataDir: string;
    extraPath?: string;
    logName: string;
}

export function startApi(
    o: ApiOptions = { port: API_PORT, mcpPort: Number(new URL(E2E_MCP_URL).port), dbName: E2E_DB, aiEnabled: false, dataDir: E2E_DATA_DIR, logName: 'api.log' },
): ChildProcess {
    const logPath = join(LOG_DIR, o.logName);
    const out = createWriteStream(logPath, { flags: 'w' });
    // 2026-06-22 — Terminal v1. cli-session-host spawns this binary for
    // every PTY. Defaulting to the fake-claude fixture keeps the E2E
    // hermetic (no real Anthropic auth needed, no $$$ per run). The
    // override hook honours an explicit env var so a developer can point
    // at the real `claude` if they want to drive a live session in a
    // local E2E debug run.
    const fakeClaudePath = join(
        REPO_ROOT,
        'e2e',
        'fixtures',
        process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.js',
    );
    const claudeBinary =
        process.env['ATLAS_CLAUDE_BINARY'] && process.env['ATLAS_CLAUDE_BINARY'].length > 0
            ? process.env['ATLAS_CLAUDE_BINARY']
            : fakeClaudePath;
    // 2026-06-25 — Mirror block for copilot. Same shape as claude above:
    // default to the fake-copilot fixture so copilot PTY sessions work in
    // the hermetic e2e stack (no real `gh copilot` install needed). An
    // explicit env override is honoured so a developer can drive the real
    // binary in a live e2e debug run.
    const fakeCopilotPath = join(
        REPO_ROOT,
        'e2e',
        'fixtures',
        process.platform === 'win32' ? 'fake-copilot.cmd' : 'fake-copilot.js',
    );
    const copilotBinary =
        process.env['ATLAS_COPILOT_BINARY'] && process.env['ATLAS_COPILOT_BINARY'].length > 0
            ? process.env['ATLAS_COPILOT_BINARY']
            : fakeCopilotPath;
    // The API runs `gh` without a shell, which on Windows finds only an .exe —
    // the real gh.exe, past fixtures/fake-gh. So there the fake is node.exe
    // linked as gh.exe, with gh.mjs preloaded (it is a no-op in other node).
    const fakeGhDir = join(REPO_ROOT, 'e2e', 'fixtures', 'fake-gh');
    const ghPath = [fakeGhDir];
    const ghEnv: Record<string, string> = {};
    if (process.platform === 'win32') {
        const bin = join(o.dataDir, 'fake-gh-bin');
        mkdirSync(bin, { recursive: true });
        const exe = join(bin, 'gh.exe');
        if (!existsSync(exe)) {
            try {
                linkSync(process.execPath, exe);
            } catch {
                copyFileSync(process.execPath, exe);
            }
        }
        ghPath.unshift(bin);
        ghEnv['NODE_OPTIONS'] = `${process.env['NODE_OPTIONS'] ?? ''} --import ${pathToFileURL(join(fakeGhDir, 'gh.mjs')).href}`.trim();
    }
    // Windows keeps PATH as `Path`; one key, so the child cannot pick the stale one.
    const { Path: winPath, ...parentEnv } = process.env;
    const child = spawn(
        'pnpm',
        // ATLAS_E2E_NO_WATCH=1: run without `tsx watch`, so edits to packages/api
        // while the suite runs (parallel work) don't restart the API mid-test.
        process.env['ATLAS_E2E_NO_WATCH'] === '1'
            ? ['--filter', '@atlas/api', 'exec', 'tsx', 'src/main.ts']
            : ['--filter', '@atlas/api', 'dev'],
        {
            cwd: REPO_ROOT,
            env: {
                ...parentEnv,
                ...ghEnv,
                API_PORT: String(o.port),
                ...(o.mcpPort ? { ATLAS_MCP_PORT: String(o.mcpPort) } : {}),
                WEB_PORT: String(WEB_PORT),
                ATLAS_PUBLIC_URL: E2E_ORIGIN,
                ATLAS_MASTER_KEY: E2E_MASTER_KEY,
                DATABASE_URL: dbUrl(o.dbName),
                ATLAS_AI_ENABLED: String(o.aiEnabled),
                // The e2e stack executes workflow steps in-process
                // (no runner on the CI box); runners.spec.ts covers the runner UI.
                ATLAS_EXECUTION: 'local',
                // Unlicensed (one seat), whatever the developer's .env holds: dotenv never overrides a set var.
                ATLAS_LICENSE: '',
                ATLAS_WORKSPACE_PATH: join(o.dataDir, 'workspace'),
                ATLAS_LOG_LEVEL: 'error',
                // Disable per-request log noise.
                ATLAS_REQUEST_LOG: 'false',
                ATLAS_CLAUDE_BINARY: claudeBinary,
                ATLAS_COPILOT_BINARY: copilotBinary,
                ATLAS_DATA_DIR: o.dataDir,
                ATLAS_TELEGRAM_API_BASE: `http://127.0.0.1:${FAKE_TELEGRAM_PORT}`,
                ATLAS_OLLAMA_BASE_URL: `http://127.0.0.1:${FAKE_LLM_PORT}`,
                // GitHub REST calls (issues, PR state, App tokens) go to a loopback fake; the
                // API honours this only with ATLAS_E2E=1 and a loopback URL (github-host.ts).
                ATLAS_E2E: '1',
                // config-repo.spec.ts backs up to a local bare repo (ADR 0056).
                ATLAS_CONFIG_REPO_ALLOW_FILE_URLS: '1',
                ATLAS_GITHUB_API_BASE: `http://127.0.0.1:${FAKE_GITHUB_API_PORT}`,
                // GitLab MR and pipeline reads: same guard (git-providers/host-env.ts).
                ATLAS_GITLAB_API_BASE: `http://127.0.0.1:${FAKE_GITLAB_API_PORT}`,
                // Bitbucket Cloud and Data Center PR calls: same guard. The DC host is a name
                // nothing resolves; its repos' clones come from local fixtures.
                ATLAS_BITBUCKET_API_BASE: `http://127.0.0.1:${FAKE_BITBUCKET_API_PORT}`,
                ATLAS_BITBUCKET_DC_HOST: 'bitbucket.e2e.test',
                ATLAS_BITBUCKET_DC_API_BASE: `http://127.0.0.1:${FAKE_BITBUCKET_DC_API_PORT}`,
                // Linear GraphQL: same guard (services/linear-api.ts); linear-bridge.spec.ts listens there.
                ATLAS_LINEAR_API_URL: `http://127.0.0.1:${FAKE_LINEAR_API_PORT}/graphql`,
                // Asana REST: same guard (services/asana-api.ts); asana-bridge.spec.ts listens there.
                ATLAS_ASANA_API_URL: `http://127.0.0.1:${FAKE_ASANA_API_PORT}/api/1.0`,
                // Azure DevOps REST: same guard (services/azdo-api.ts); azdo-bridge.spec.ts listens there.
                ATLAS_AZDO_API_URL: `http://127.0.0.1:${FAKE_AZDO_API_PORT}`,
                ...(existsSync(join(PUSH_TLS_DIR, 'cert.pem')) ? { NODE_EXTRA_CA_CERTS: join(PUSH_TLS_DIR, 'cert.pem') } : {}),
                // Add repo specs clone / connect github.com/atlas-e2e/* from
                // local bare repos (helpers/fake-github.ts).
                ...fakeGithubGitEnv(),
                // ...and their workflows' "open a PR" step reaches a fake `gh`
                // (fixtures/fake-gh) instead of api.github.com.
                PATH: [...(o.extraPath ? [o.extraPath] : []), ...ghPath, process.env['PATH'] ?? winPath ?? ''].join(delimiter),
            },
            shell: process.platform === 'win32',
            // POSIX: lead a process group so teardown can stop pnpm AND the
            // node / vite / fake-CLI processes under it (signalling pnpm
            // alone left them listening). Windows uses taskkill /T instead.
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
        },
    );
    child.stdout?.pipe(out);
    child.stderr?.pipe(out);
    return child;
}

function startWeb(): ChildProcess {
    const logPath = join(LOG_DIR, 'web.log');
    const out = createWriteStream(logPath, { flags: 'w' });
    // Web port + proxy target are picked up by vite.config.ts from
    // env (WEB_PORT + API_PROXY_TARGET). Invoking vite directly through
    // `pnpm exec` bypasses any port flags the package's dev script
    // might set.
    // 2026-06-23 — `--host 127.0.0.1` mirrors what the api binds to so
    // the waitForUrl probe (also 127.0.0.1) finds a listener. Without
    // this Vite 6 defaults to `server.host='localhost'` which on Windows
    // binds IPv6-only (`::1`), and the v4 probe times out while Vite
    // happily reports "ready" in the log.
    //
    // T1 — `ATLAS_E2E_PROD=1` switches the web from `vite` (dev) to
    // `vite preview` (serves the production build). Required for prod-
    // build perf measurement: dev-mode TTI is dominated by on-demand
    // module compilation tails and does not reflect what users see.
    const prodMode = process.env['ATLAS_E2E_PROD'] === '1';
    const viteArgs = prodMode
        ? ['preview', '--strictPort', '--host', '127.0.0.1', '--port', String(WEB_PORT)]
        : ['--strictPort', '--host', '127.0.0.1'];
    const child = spawn(
        'pnpm',
        ['--filter', '@atlas/web', 'exec', 'vite', ...viteArgs],
        {
            cwd: REPO_ROOT,
            env: {
                ...process.env,
                WEB_PORT: String(WEB_PORT),
                API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}`,
                VITE_API_BASE_URL: `http://127.0.0.1:${API_PORT}`,
            },
            shell: process.platform === 'win32',
            // POSIX: lead a process group so teardown can stop pnpm AND the
            // node / vite / fake-CLI processes under it (signalling pnpm
            // alone left them listening). Windows uses taskkill /T instead.
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
        },
    );
    child.stdout?.pipe(out);
    child.stderr?.pipe(out);
    return child;
}

export default async function globalSetup(): Promise<void> {
    mkdirSync(LOG_DIR, { recursive: true });

    // Skip the heavy setup when running in "specs only" debug mode —
    // useful when the API + Web are already up from a `pnpm dev`
    // session and you just want to iterate on a spec.
    if (process.env['E2E_SKIP_SETUP'] === '1') {
        if (!existsSync(PID_FILE)) writeFileSync(PID_FILE, JSON.stringify({ skipped: true }));
        return;
    }

    rmSync(E2E_DATA_DIR, { recursive: true, force: true });
    mkdirSync(E2E_DATA_DIR, { recursive: true });
    await pushTls();

    // eslint-disable-next-line no-console
    console.log('[e2e] dropping + creating atlas_e2e...');
    await dropAndCreateDb();
    // eslint-disable-next-line no-console
    console.log('[e2e] running migrations...');
    await migrate();
    // eslint-disable-next-line no-console
    console.log('[e2e] seeding...');
    await seed();

    // eslint-disable-next-line no-console
    console.log(`[e2e] spawning api on :${API_PORT}...`);
    const apiChild = startApi();
    // eslint-disable-next-line no-console
    console.log(`[e2e] spawning web on :${WEB_PORT}...`);
    const webChild = startWeb();

    writeFileSync(
        PID_FILE,
        JSON.stringify({
            apiPid: apiChild.pid,
            webPid: webChild.pid,
            platform: process.platform,
        }),
    );

    // 2026-06-23 — Both api (`HOST='127.0.0.1'` in api/src/main.ts) and
    // vite (default `server.host='localhost'` → 127.0.0.1) bind to the
    // IPv4 loopback. On Windows, Node's fetch resolves `localhost` to
    // `::1` first and the connect to the IPv6 loopback hangs because no
    // listener is there; happy-eyeballs fallback to v4 doesn't reliably
    // kick in within the per-poll timeout. Hit the IPv4 address directly.
    await waitForUrl(`http://127.0.0.1:${API_PORT}/api/health`, 'api');
    await waitForUrl(`http://127.0.0.1:${WEB_PORT}/`, 'web');
    await bootstrapAdmin(join(LOG_DIR, 'api.log'));
    // Terminal sessions are personal; the seeded ones belong to the admin /setup just made.
    sql(`UPDATE cli_sessions SET user_id = ${E2E_RECIPIENT} WHERE user_id IS NULL`);

    // eslint-disable-next-line no-console
    console.log('[e2e] stack ready');
}
