import type { SspartIconName } from '@sspart/ui/icon';
import type { AgentCli } from '@atlas/shared';

// Stand-ins, not official marks: a chip for Ollama (it runs on your own hardware), a bot for Copilot, and so on.
const CLI_ICON: Record<AgentCli, SspartIconName> = {
    claude: 'terminal',
    copilot: 'bot',
    ollama: 'chip',
    codex: 'code',
    gemini: 'grid',
    opencode: 'file',
};

export function cliIcon(cli: AgentCli): SspartIconName {
    return CLI_ICON[cli];
}
