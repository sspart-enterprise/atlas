// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { SspartButton } from '@sspart/ui/button';
import { COLOR } from '../../theme/colors.js';
import { iconFor } from '../../theme/icons.js';
import { MOBILE_SHELL } from '../../theme/tokens.js';
import { useIsMobile } from '../../hooks/useIsMobile.js';

/** The page's main action on a phone, floating above the bottom bar. */
export function PageFab({ onClick, label, icon = 'add' }: { onClick: () => void; label: string; icon?: string }) {
    if (!useIsMobile()) return null;
    return (
        <>
            {/* Room to scroll the page's end clear of the button. */}
            <Box data-testid="page-fab-space" sx={{ height: 60 }} />
            <Box
                data-testid="page-fab"
                sx={{
                    position: 'fixed',
                    right: 16,
                    bottom: `calc(${MOBILE_SHELL.fabBottomOffset}px + env(safe-area-inset-bottom))`,
                    zIndex: (t) => t.zIndex.appBar - 1,
                    borderRadius: '8px',
                    boxShadow: COLOR.shadow.lg,
                }}
            >
                <SspartButton size="large" icon={iconFor(icon)} onClick={onClick}>
                    {label}
                </SspartButton>
            </Box>
        </>
    );
}
