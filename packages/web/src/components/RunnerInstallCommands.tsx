// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { font } from '@sspart/core/tokens';

/** The element id the My runners empty state scrolls to. */
export const RUNNER_INSTALL_COMMANDS_ID = 'runner-install-commands';

export function runnerInstallLines(origin = window.location.origin): string[] {
    return [
        // npm 12 refuses remote tarballs by default, so download first and install
        // the local file. npm 11+ skips install scripts unless allowed; node-pty
        // and esbuild need theirs.
        `curl -fsSLo atlas-runner.tgz ${origin}/runner/atlas-runner.tgz`,
        'npm i -g --allow-scripts=node-pty,esbuild ./atlas-runner.tgz',
        // On a terminal, configure asks for the rest (name, workspace, port), checks git, gh and the
        // AI CLI, and offers to start the runner. Scripts pass --name and --workspace as well.
        `atlas-runner configure --url ${origin}`,
    ];
}

/** Install, configure and start a runner against this Atlas (My runners, the Get started checklist). */
export function RunnerInstallCommands() {
    return (
        <Box
            id={RUNNER_INSTALL_COMMANDS_ID}
            component="pre"
            sx={{ m: 0, p: 0.75, bgcolor: 'action.hover', borderRadius: 1, fontFamily: font.mono, fontSize: 12, overflowX: 'auto' }}
        >
            {runnerInstallLines().join('\n')}
        </Box>
    );
}
