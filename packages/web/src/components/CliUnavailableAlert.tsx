// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { SxProps, Theme } from '@mui/material/styles';
import type { AgentCli } from '@atlas/shared';
import { cliUnavailableMessage, useMissingCli } from '../hooks/useCliAvailability.js';
import { SspartAlert } from '@sspart/ui/feedback';

interface Props {
    cli: AgentCli | null | undefined;
    /** Marketplace copy: the agent isn't local yet, so "switch after installing". */
    beforeInstall?: boolean;
    sx?: SxProps<Theme>;
}

/** Renders nothing until availability is known and the CLI's binary is missing. */
export function CliUnavailableAlert({ cli, beforeInstall = false, sx }: Props) {
    const missing = useMissingCli(cli);
    if (!missing) return null;
    return (
        <Box sx={sx ?? {}}><SspartAlert tone="warning">
            {cliUnavailableMessage(missing, { beforeInstall })}
        </SspartAlert></Box>
    );
}
