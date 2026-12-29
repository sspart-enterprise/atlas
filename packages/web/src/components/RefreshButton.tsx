// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartIconButton } from '@sspart/ui/button';


interface Props {
    onRefresh: () => void;
    isFetching: boolean;
    tooltipLabel?: string;
    size?: 'small' | 'medium';
}

export function RefreshButton({
    onRefresh,
    isFetching,
    tooltipLabel = 'Refresh page data',
    size = 'small',
}: Props) {
    return (
        <SspartIconButton
                    icon={<Box
                        component="span"
                        aria-hidden="true"
                        sx={{
                            display: 'inline-flex',
                            animation: isFetching ? 'refresh-spin 0.9s linear infinite' : 'none',

                            '@keyframes refresh-spin': {
                                from: { transform: 'rotate(0deg)' },
                                to: { transform: 'rotate(360deg)' },
                            }
                        }}>
                        <SspartIcon name='refresh' size={size === 'small' ? 18 : 20} />
                    </Box>}
                    label={tooltipLabel}
                    size={size}
                    // Not `disabled`: that would drop the keyboard focus on every refresh.
                    aria-disabled={isFetching}
                    onClick={() => {
                        if (!isFetching) onRefresh();
                    }} />
    );
}
