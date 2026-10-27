import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { IRunnerCapabilities } from '@atlas/shared';

const exec = promisify(execFile);

async function version(bin: string, args: string[] = ['--version']): Promise<string | null> {
    try {
        const { stdout } = await exec(bin, args, { timeout: 15_000, windowsHide: true, shell: process.platform === 'win32' });
        return stdout.toString().trim().split(/\r?\n/)[0] ?? '';
    } catch {
        return null;
    }
}

/** What this machine can run (spec §7.3 `hello.capabilities`), so dispatch only sends what it can do. */
export async function probeCapabilities(aiEnabled: boolean): Promise<IRunnerCapabilities> {
    const [gitV, ghV, claudeV, copilotV] = await Promise.all([version('git'), version('gh'), version('claude'), version('copilot')]);
    let ghLoggedIn: boolean | null = null;
    if (ghV !== null) {
        try {
            await exec('gh', ['auth', 'status'], { timeout: 15_000, windowsHide: true, shell: process.platform === 'win32' });
            ghLoggedIn = true;
        } catch {
            ghLoggedIn = false;
        }
    }
    const versions: Record<string, string> = {};
    for (const [k, v] of Object.entries({ git: gitV, gh: ghV, claude: claudeV, copilot: copilotV })) if (v !== null) versions[k] = v;
    return {
        git: gitV !== null,
        gh: ghV !== null,
        claude: claudeV !== null,
        copilot: copilotV !== null,
        // Ollama runs the Claude Code binary against a local server.
        ollama: claudeV !== null,
        versions,
        logged_in: { gh: ghLoggedIn },
        simulated: !aiEnabled,
    };
}
