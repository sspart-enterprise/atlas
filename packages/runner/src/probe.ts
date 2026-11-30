import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cliBinaryFor, RUNNER_PROBED_TOOLS, RunnerToolNameSchema, type AgentCli, type IRunnerCapabilities } from '@atlas/shared';
import { envFile, type IEnvFile } from './env-file.js';

const exec = promisify(execFile);

/** The AI CLI every spawn (agent runs, terminals, one-shots, this probe) uses. Ollama runs Claude Code. */
export function cliBinary(cli: AgentCli): string {
    return cliBinaryFor(cli, process.env);
}

function quoteForCmd(arg: string): string {
    return /[\s"&|<>^]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

/**
 * npm's `.cmd` shims need cmd.exe on Windows. The shell gets one quoted
 * command line: shell + an args array is deprecated (DEP0190) and Node only
 * joined them with spaces anyway.
 */
export function shellSpawn(bin: string, args: readonly string[]): { file: string; args: string[]; shell: boolean } {
    if (process.platform !== 'win32') return { file: bin, args: [...args], shell: false };
    return { file: [bin, ...args].map(quoteForCmd).join(' '), args: [], shell: true };
}

const VERSION_LINE_MAX = 200;

/** The first non-empty line of `<bin> <args>` (stdout, else stderr: `java -version`), or null when it fails. */
async function version(bin: string, args: string[] = ['--version'], env: NodeJS.ProcessEnv): Promise<string | null> {
    try {
        const s = shellSpawn(bin, args);
        const { stdout, stderr } = await exec(s.file, s.args, { timeout: 15_000, windowsHide: true, shell: s.shell, env });
        const first = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
        // Capped: an ATLAS_RUNNER_TOOLS wrapper could print anything (F13).
        return (first(stdout.toString()) ?? first(stderr.toString()) ?? '').slice(0, VERSION_LINE_MAX);
    } catch {
        return null;
    }
}

/** Exit 0 is logged in, non-zero is not; null when the CLI is not installed or has no safe check. */
async function loggedIn(bin: string, args: readonly string[] | undefined, installed: boolean, env: NodeJS.ProcessEnv): Promise<boolean | null> {
    if (!installed || !args) return null;
    try {
        const s = shellSpawn(bin, args);
        await exec(s.file, s.args, { timeout: 15_000, windowsHide: true, shell: s.shell, env });
        return true;
    } catch {
        return false;
    }
}

/**
 * A login check per AI CLI: argv that exits 0 logged in and non-zero logged out, never prompts
 * and calls no model. A CLI left out reports `null` ("Login not checked").
 * `claude auth status` was verified on Claude Code 2.1: exit 0 logged in, 1 with an empty
 * CLAUDE_CONFIG_DIR, no model call.
 * ponytail: the others wait until each candidate (`codex login status`, …) is verified the same
 * way, logged in and out; never log out a user's CLI to find out.
 */
const LOGIN_CHECKS: Partial<Record<'claude' | 'codex' | 'copilot' | 'gemini' | 'opencode', string[]>> = {
    claude: ['auth', 'status'],
};

/** `<tool> --version`, except where the tool spells it otherwise. */
const TOOL_VERSION_ARGS: Record<string, string[]> = { java: ['-version'], go: ['version'] };

function toolsToProbe(): string[] {
    const extra = (process.env['ATLAS_RUNNER_TOOLS'] ?? '')
        .split(',')
        .map((t) => t.trim())
        .filter((t) => RunnerToolNameSchema.safeParse(t).success);
    return [...new Set<string>([...RUNNER_PROBED_TOOLS, ...extra])];
}

/** What this machine can run (`hello.capabilities`), so dispatch only sends what it can do. Runs with the env file merged. */
export async function probeCapabilities(aiEnabled: boolean, file: IEnvFile = envFile()): Promise<IRunnerCapabilities> {
    const env: NodeJS.ProcessEnv = { ...process.env, ...file.env };
    const tools = toolsToProbe();
    const [gitV, ghV, glabV, claudeV, copilotV, codexV, geminiV, opencodeV, ...toolVersions] = await Promise.all([
        version('git', undefined, env),
        version('gh', undefined, env),
        version('glab', undefined, env),
        version(cliBinary('claude'), undefined, env),
        version(cliBinary('copilot'), undefined, env),
        version(cliBinary('codex'), undefined, env),
        version(cliBinary('gemini'), undefined, env),
        version(cliBinary('opencode'), undefined, env),
        ...tools.map((t) => version(t, TOOL_VERSION_ARGS[t], env)),
    ]);
    const auth = ['auth', 'status'];
    const [ghIn, glabIn, claudeIn, codexIn, copilotIn, geminiIn, opencodeIn] = await Promise.all([
        loggedIn('gh', auth, ghV !== null, env),
        loggedIn('glab', auth, glabV !== null, env),
        loggedIn(cliBinary('claude'), LOGIN_CHECKS.claude, claudeV !== null, env),
        loggedIn(cliBinary('codex'), LOGIN_CHECKS.codex, codexV !== null, env),
        loggedIn(cliBinary('copilot'), LOGIN_CHECKS.copilot, copilotV !== null, env),
        loggedIn(cliBinary('gemini'), LOGIN_CHECKS.gemini, geminiV !== null, env),
        loggedIn(cliBinary('opencode'), LOGIN_CHECKS.opencode, opencodeV !== null, env),
    ]);
    const versions: Record<string, string> = {};
    for (const [k, v] of Object.entries({ git: gitV, gh: ghV, glab: glabV, claude: claudeV, copilot: copilotV, codex: codexV, gemini: geminiV, opencode: opencodeV })) if (v != null) versions[k] = v;
    const found: Record<string, string> = {};
    tools.forEach((t, i) => {
        const v = toolVersions[i];
        if (v != null) found[t] = v;
    });
    return {
        git: gitV != null,
        gh: ghV != null,
        glab: glabV != null,
        claude: claudeV != null,
        copilot: copilotV != null,
        // Ollama runs the Claude Code binary against a local server.
        ollama: claudeV != null,
        codex: codexV != null,
        gemini: geminiV != null,
        opencode: opencodeV != null,
        versions,
        logged_in: { gh: ghIn, glab: glabIn, claude: claudeIn, codex: codexIn, copilot: copilotIn, gemini: geminiIn, opencode: opencodeIn },
        simulated: !aiEnabled,
        arch: process.arch,
        tools: found,
        env_keys: file.keys,
        env_file: file.path,
        probed_at: new Date().toISOString(),
    };
}
