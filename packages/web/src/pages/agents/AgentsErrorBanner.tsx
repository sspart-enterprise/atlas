import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import { COLOR } from '../../theme/colors.js';

interface Props {
    onRetry: () => void;
}

export function AgentsErrorBanner({ onRetry }: Props) {
    return (
        <Box
            sx={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 1,
                px: 1.5,
                py: 1,
                borderRadius: '10px',
                border: `1px solid color-mix(in srgb, ${COLOR.warning.mark} 25%, transparent)`,
                background: `color-mix(in srgb, ${COLOR.warning.fill} 8%, ${COLOR.bg.elevated})`,
                mb: 2,
            }}
        >
            <Box
                component="span"
                className="material-symbols-rounded"
                aria-hidden="true"
                sx={{ fontSize: 20, color: COLOR.warning.fg, mt: '2px' }}
            >
                warning
            </Box>
            <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography
                    sx={{ fontSize: 13.5, fontWeight: 600, color: COLOR.text.primary, mb: 0.125 }}
                >
                    Couldn&apos;t load agent statuses
                </Typography>
                <Typography sx={{ fontSize: 12.5, color: COLOR.text.secondary, lineHeight: 1.55 }}>
                    The runtime queue is unreachable. Cards below show config from disk, but live
                    status, queue depth, and last-run times are stale.
                </Typography>
            </Box>
            <Button
                variant="outlined"
                onClick={onRetry}
                startIcon={
                    <Box
                        component="span"
                        className="material-symbols-rounded"
                        aria-hidden="true"
                        sx={{ fontSize: 16 }}
                    >
                        refresh
                    </Box>
                }
                sx={{
                    textTransform: 'none',
                    fontWeight: 500,
                    fontSize: 13,
                    color: COLOR.text.primary,
                    borderColor: COLOR.border.base,
                    bgcolor: COLOR.bg.elevated,
                    '&:hover': {
                        borderColor: COLOR.border.control,
                        bgcolor: COLOR.neutral.bg,
                    },
                }}
            >
                Retry
            </Button>
        </Box>
    );
}
