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

/** What this machine can run (`hello.capabilities`), so dispatch only sends what it can do. */
export async function probeCapabilities(aiEnabled: boolean): Promise<IRunnerCapabilities> {
    const [gitV, ghV, claudeV, copilotV, codexV] = await Promise.all([
        version('git'),
        version('gh'),
        version(cliBinary('claude')),
        version(cliBinary('copilot')),
        version(cliBinary('codex')),
    ]);
    let ghLoggedIn: boolean | null = null;
    if (ghV !== null) {
        try {
            const s = shellSpawn('gh', ['auth', 'status']);
            await exec(s.file, s.args, { timeout: 15_000, windowsHide: true, shell: s.shell });
            ghLoggedIn = true;
        } catch {
            ghLoggedIn = false;
        }
    }
    const versions: Record<string, string> = {};
    for (const [k, v] of Object.entries({ git: gitV, gh: ghV, claude: claudeV, copilot: copilotV, codex: codexV })) if (v !== null) versions[k] = v;
    return {
        git: gitV !== null,
        gh: ghV !== null,
        claude: claudeV !== null,
        copilot: copilotV !== null,
        // Ollama runs the Claude Code binary against a local server.
        ollama: claudeV !== null,
        codex: codexV !== null,
        versions,
        logged_in: { gh: ghLoggedIn },
        simulated: !aiEnabled,
    };
}
