import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cliBinaryFor, type AgentCli, type IRunnerCapabilities } from '@atlas/shared';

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

async function version(bin: string, args: string[] = ['--version']): Promise<string | null> {
    try {
        const s = shellSpawn(bin, args);
        const { stdout } = await exec(s.file, s.args, { timeout: 15_000, windowsHide: true, shell: s.shell });
        return stdout.toString().trim().split(/\r?\n/)[0] ?? '';
    } catch {
        return null;
    }
}

/** Exit 0 from `<bin> auth status` is logged in; null when the CLI is not installed. */
async function loggedIn(bin: 'gh' | 'glab', installed: boolean): Promise<boolean | null> {
    if (!installed) return null;
    try {
        const s = shellSpawn(bin, ['auth', 'status']);
        await exec(s.file, s.args, { timeout: 15_000, windowsHide: true, shell: s.shell });
        return true;
    } catch {
        return false;
    }
}

/** What this machine can run (`hello.capabilities`), so dispatch only sends what it can do. */
export async function probeCapabilities(aiEnabled: boolean): Promise<IRunnerCapabilities> {
    const [gitV, ghV, glabV, claudeV, copilotV, codexV, geminiV] = await Promise.all([
        version('git'),
        version('gh'),
        version('glab'),
        version(cliBinary('claude')),
        version(cliBinary('copilot')),
        version(cliBinary('codex')),
        version(cliBinary('gemini')),
    ]);
    const [ghLoggedIn, glabLoggedIn] = await Promise.all([loggedIn('gh', ghV !== null), loggedIn('glab', glabV !== null)]);
    const versions: Record<string, string> = {};
    for (const [k, v] of Object.entries({ git: gitV, gh: ghV, glab: glabV, claude: claudeV, copilot: copilotV, codex: codexV, gemini: geminiV })) if (v !== null) versions[k] = v;
    return {
        git: gitV !== null,
        gh: ghV !== null,
        glab: glabV !== null,
        claude: claudeV !== null,
        copilot: copilotV !== null,
        // Ollama runs the Claude Code binary against a local server.
        ollama: claudeV !== null,
        codex: codexV !== null,
        gemini: geminiV !== null,
        versions,
        logged_in: { gh: ghLoggedIn, glab: glabLoggedIn, claude: null, codex: null, copilot: null, gemini: null },
        simulated: !aiEnabled,
        arch: process.arch,
        tools: {},
        env_keys: [],
        env_file: '',
        probed_at: new Date().toISOString(),
    };
}
