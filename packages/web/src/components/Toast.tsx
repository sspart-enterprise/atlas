import Box from '@mui/material/Box';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';

import { SspartText } from '@sspart/ui/layout';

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
                        <SspartText variant='body3' weight={600}>
                            {t.message}
                        </SspartText>
                        {t.detail && (
                            <SspartText variant='caption2' tone='secondary' mono truncate as='p'>
                                {t.detail}
                            </SspartText>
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
