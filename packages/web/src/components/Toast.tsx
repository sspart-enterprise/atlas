import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';

import { SspartIcon } from '@sspart/ui/icon';

const MONO = '"JetBrains Mono", monospace';

// Toasts carry no tone, so read it off the wording every failure toast uses.
const FAILURE = /\b(couldn'?t|could not|cannot|can'?t|failed|blocked|error)\b/i;

function iconForMessage(message: string) {
    if (FAILURE.test(message))
        return (
            <SspartIcon
                name='alert'
                size={16}
                style={{
                    color: COLOR.error.fg
                }} />
        );
    if (/copied/i.test(message))
        return (
            <SspartIcon
                name='link'
                size={16}
                style={{
                    color: COLOR.success.fg
                }} />
        );
    return (
        <SspartIcon
            name='folder-open'
            size={16}
            style={{
                color: COLOR.success.fg
            }} />
    );
}

export function Toast() {
    const { toasts, dismiss } = useToast();

    // Always mounted and a live region: a screen reader only announces text added to a region
    // that already exists, and many failures are reported nowhere but here.
    return (
        <Box
            role="status"
            aria-live="polite"
            sx={{
                position: 'fixed',
                bottom: 24,
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: (t) => t.zIndex.snackbar,
                display: 'flex',
                flexDirection: 'column',
                gap: 0.75,
                pointerEvents: 'none',
            }}
        >
            {toasts.map((t) => (
                <Box
                    key={t.id}
                    sx={{
                        pointerEvents: 'auto',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        minWidth: 360,
                        maxWidth: 560,
                        px: 1.5,
                        py: 1,
                        bgcolor: COLOR.bg.elevated,
                        color: COLOR.text.primary,
                        border: `1px solid ${COLOR.border.base}`,
                        borderRadius: '999px',
                        boxShadow: 'var(--ss-shadow-xl)',
                    }}
                >
                    {iconForMessage(t.message)}
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography
                            sx={{ fontSize: 13, fontWeight: 600, color: COLOR.text.primary }}
                        >
                            {t.message}
                        </Typography>
                        {t.detail && (
                            <Typography
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 11,
                                    color: COLOR.text.secondary,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                {t.detail}
                            </Typography>
                        )}
                    </Box>
                    {t.action && (
                        <Box
                            component="button"
                            onClick={() => {
                                t.action!.onClick();
                                dismiss(t.id);
                            }}
                            sx={{
                                background: 'none',
                                border: 'none',
                                color: COLOR.brand.fg,
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: 'pointer',
                                px: 0.5,
                                '&:hover': { color: COLOR.text.secondary },
                            }}
                        >
                            {t.action.label}
                        </Box>
                    )}
                </Box>
            ))}
        </Box>
    );
}
