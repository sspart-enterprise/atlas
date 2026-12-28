import Box from '@mui/material/Box';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartIconButton } from '@sspart/ui/button';

import { SspartTooltip } from '@sspart/ui/feedback';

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
        <SspartTooltip title={isFetching ? 'Refreshing…' : tooltipLabel}>
            <span>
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
                    onClick={onRefresh}
                    disabled={isFetching} />
            </span>
        </SspartTooltip>
    );
}
