import type { SvgIconComponent } from '@mui/icons-material';
import TerminalRounded from '@mui/icons-material/TerminalRounded';
import SmartToyRounded from '@mui/icons-material/SmartToyRounded';
import MemoryRounded from '@mui/icons-material/MemoryRounded';
import CodeRounded from '@mui/icons-material/CodeRounded';
import GridViewRounded from '@mui/icons-material/GridViewRounded';
import SourceRounded from '@mui/icons-material/SourceRounded';
import type { AgentCli } from '@atlas/shared';

// Per-CLI icon, kept apart from `cliPresentation.ts` so label-only consumers
// (filter chips, pickers, the analytics card) don't drag three React icon
// components into their chunk. Import this ONLY where an icon is rendered.
//
// None of these are official marks — MUI ships no Claude, Copilot, Ollama or
// Codex or Gemini logo. They are deliberate stand-ins: a terminal for Claude
// Code, a bot for Copilot, a memory chip for Ollama (it runs on your own
// hardware), a code glyph for Codex, a grid for Gemini and a source file for OpenCode. Gemini reuses an icon
// the app already ships: every icon lands in the startup `mui-icons` chunk, so
// a new one (ADR 0047 decision 23: the plan's AutoAwesomeRounded; ADR 0048: DataObjectRounded) would grow every route's first visit.
const CLI_ICON: Record<AgentCli, SvgIconComponent> = {
    claude: TerminalRounded,
    copilot: SmartToyRounded,
    ollama: MemoryRounded,
    codex: CodeRounded,
    gemini: GridViewRounded,
    opencode: SourceRounded,
};

export function cliIcon(cli: AgentCli): SvgIconComponent {
    return CLI_ICON[cli];
}
