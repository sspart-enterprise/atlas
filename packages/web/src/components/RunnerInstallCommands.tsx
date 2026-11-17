import Box from '@mui/material/Box';
import { TYPOGRAPHY } from '../theme/tokens.js';

/** The element id the My runners empty state scrolls to. */
export const RUNNER_INSTALL_COMMANDS_ID = 'runner-install-commands';

export function runnerInstallLines(origin = window.location.origin): string[] {
    return [
        // npm 12 refuses remote tarballs by default, so download first and install
        // the local file. npm 11+ skips install scripts unless allowed; node-pty
        // and esbuild need theirs.
        `curl -fsSLo atlas-runner.tgz ${origin}/runner/atlas-runner.tgz`,
        'npm i -g --allow-scripts=node-pty,esbuild ./atlas-runner.tgz',
        `atlas-runner configure --url ${origin} --name laptop --workspace <folder for clones and worktrees>`,
        'atlas-runner run --name laptop',
    ];
}

/** Install, configure and start a runner against this Atlas (My runners, the Get started checklist). */
export function RunnerInstallCommands() {
    return (
        <Box
            id={RUNNER_INSTALL_COMMANDS_ID}
            component="pre"
            sx={{ m: 0, p: 1.5, bgcolor: 'action.hover', borderRadius: 1, fontFamily: TYPOGRAPHY.fontFamilyMono, fontSize: 12, overflowX: 'auto' }}
        >
            {runnerInstallLines().join('\n')}
        </Box>
    );
}
