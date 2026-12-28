import type { KeyboardEvent, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../../theme/colors.js';

const MONO = '"JetBrains Mono", monospace';

/**
 * The filter pills on both tabs: one row that scrolls sideways instead of
 * wrapping, so four pills with counts never push the layout around at 390px.
 */
export function PillRow({ children, label }: { children: ReactNode; label: string }) {
    return (
        <Box
            role="group"
            aria-label={label}
            sx={{
                display: 'flex',
                flexWrap: 'nowrap',
                gap: 0.5,
                minWidth: 0,
                overflowX: 'auto',
                scrollSnapType: 'x proximity',
                scrollbarWidth: 'none',
                '&::-webkit-scrollbar': { display: 'none' },
                // Room for the pills' focus ring inside the scroll clip.
                py: 0.25,
                '& > *': { flexShrink: 0, whiteSpace: 'nowrap', scrollSnapAlign: 'start' },
            }}
        >
            {children}
        </Box>
    );
}

interface CardProps {
    icon: ReactNode;
    title: string;
    /** Status chip, at the start of the bottom line (never beside the title). */
    chip?: ReactNode;
    /** Kept beside the chip, e.g. a held send's "sends 08:00". */
    chipDetail?: ReactNode;
    message: string;
    /** Item id · relative time — set in mono. */
    meta: ReactNode;
    /** Shown under the meta line in the error colour (failed deliveries), or
     *  muted for a note that is not an error (a skipped send). */
    alert?: string | null;
    alertMuted?: boolean;
    /** Fixed 40px zone on the right: a button, or a chevron for a link card. */
    action?: ReactNode;
    tone?: 'default' | 'held' | 'unread';
    onOpen?: () => void;
    'aria-label'?: string;
}

/**
 * One notification on a phone: a fixed 32px icon, a middle that is always
 * title line (full width) → message (2 lines max) → status line (when there is
 * a chip) → mono meta line, and a fixed 40px action
 * zone. Every card has the same three tracks, so a long message or a missing
 * item id never shifts the columns of the next card.
 */
export function NotificationCard({
    icon,
    title,
    chip,
    chipDetail,
    message,
    meta,
    alert,
    alertMuted = false,
    action,
    tone = 'default',
    onOpen,
    'aria-label': ariaLabel,
}: CardProps) {
    const clickable = onOpen !== undefined;
    return (
        <Box
            data-testid="notification-card"
            {...(clickable
                ? {
                      role: 'button',
                      tabIndex: 0,
                      'aria-label': ariaLabel ?? title,
                      onClick: onOpen,
                      onKeyDown: (e: KeyboardEvent) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onOpen();
                          }
                      },
                  }
                : {})}
            sx={{
                display: 'grid',
                gridTemplateColumns: '32px minmax(0, 1fr) 40px',
                columnGap: 1.5,
                alignItems: 'start',
                px: 1.5,
                py: 1.5,
                bgcolor: COLOR.bg.elevated,
                // State is an edge bar, not a fill: a tinted card swallowed
                // icon tiles of the same tint. Gold = held, blue = unread.
                boxShadow:
                    tone === 'held'
                        ? `inset 3px 0 0 ${COLOR.warning.mark}`
                        : tone === 'unread'
                          ? `inset 3px 0 0 ${COLOR.brand.mark}`
                          : 'none',
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: 1.5,
                cursor: clickable ? 'pointer' : 'default',
                '&:focus-visible': {
                    outline: `2px solid ${COLOR.brand.mark}`,
                    outlineOffset: 2,
                },
            }}
        >
            <Box sx={{ width: 32, height: 32 }}>{icon}</Box>
            <Box sx={{ minWidth: 0 }}>
                <Typography
                    component="div"
                    sx={{
                        minHeight: 22,
                        fontSize: 14,
                        fontWeight: 600,
                        lineHeight: 1.4,
                        // Line up with the 32px icon tile's centre.
                        pt: 0.125,
                        color: COLOR.text.primary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                    }}
                >
                    {title}
                </Typography>
                <Typography
                    sx={{
                        mt: 0.25,
                        fontSize: 13,
                        lineHeight: 1.45,
                        color: COLOR.text.secondary,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                        overflowWrap: 'anywhere',
                    }}
                >
                    {message}
                </Typography>
                {/* The status gets its own line (chip + detail), so it never squeezes the
                    title and "sends 08:00" is never ellipsised away with the meta. */}
                {chip && (
                    <Box
                        data-testid="notification-card-status"
                        sx={{
                            mt: 0.75,
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            columnGap: 0.75,
                            rowGap: 0.5,
                        }}
                    >
                        {chip}
                        {chipDetail && (
                            <Box
                                component="span"
                                sx={{
                                    fontFamily: MONO,
                                    fontSize: 11,
                                    color: COLOR.text.secondary,
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                {chipDetail}
                            </Box>
                        )}
                    </Box>
                )}
                <Typography
                    component="div"
                    sx={{
                        mt: 0.5,
                        fontFamily: MONO,
                        fontSize: 11,
                        lineHeight: 1.4,
                        color: COLOR.text.secondary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                    }}
                >
                    {meta}
                </Typography>
                {alert && (
                    <Typography
                        sx={{
                            mt: 0.25,
                            fontFamily: MONO,
                            fontSize: 11,
                            color: alertMuted ? COLOR.text.secondary : COLOR.error.fg,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {alert}
                    </Typography>
                )}
            </Box>
            <Box sx={{ width: 40, display: 'flex', justifyContent: 'center', mt: -0.5 }}>
                {action}
            </Box>
        </Box>
    );
}
