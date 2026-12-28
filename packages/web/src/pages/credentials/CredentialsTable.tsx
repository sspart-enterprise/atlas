import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../../theme/colors.js';
import { GIT_PROVIDER_LABELS, type ICredential } from '@atlas/shared';
import { CredentialRowMenu } from './CredentialRowMenu.js';
import { relativeTime } from '../../utils/time.js';

import { SspartIcon } from '@sspart/ui/icon';

import { SspartIconButton } from '@sspart/ui/button';

const MONO = '"JetBrains Mono", monospace';

interface Props {
    rows: ICredential[];
    onEdit: (id: string) => void;
    onDelete: (id: string) => void;
}

type StatusKind = 'active' | 'expiring' | 'unused';

const EXPIRY_WARN_DAYS = 30;

/** Days until expiry when inside the warning window, else null. A GitHub App's
 *  `expires_at` is its ~1h installation token, which the API re-mints itself,
 *  so it never counts as expiring. */
export function daysUntilExpiry(c: ICredential): number | null {
    if (c.kind === 'github_app' || !c.expires_at) return null;
    const expMs = new Date(c.expires_at).getTime();
    if (Number.isNaN(expMs)) return null;
    const days = Math.round((expMs - Date.now()) / (1000 * 60 * 60 * 24));
    return days >= 0 && days <= EXPIRY_WARN_DAYS ? days : null;
}

function deriveStatus(c: ICredential): { kind: StatusKind; label: string } {
    const now = Date.now();
    const expiresInDays = daysUntilExpiry(c);
    if (expiresInDays !== null) {
        return { kind: 'expiring', label: `Expires in ${expiresInDays} d` };
    }
    if (c.last_used_at) {
        const days = Math.round((now - new Date(c.last_used_at).getTime()) / (1000 * 60 * 60 * 24));
        if (days >= 30) return { kind: 'unused', label: `Unused ${days} d` };
    } else {
        const created = new Date(c.created_at).getTime();
        const days = Math.round((now - created) / (1000 * 60 * 60 * 24));
        if (days >= 30) return { kind: 'unused', label: `Unused 30 d` };
    }
    return { kind: 'active', label: 'Active' };
}

function StatusChip({ status }: { status: { kind: StatusKind; label: string } }) {
    const palette = {
        active: { bg: 'rgba(49,171,70,.12)', fg: COLOR.brand.fg },
        expiring: { bg: 'rgba(223,172,45,.14)', fg: COLOR.warning.fg },
        unused: { bg: COLOR.neutral.bg, fg: COLOR.text.secondary },
    }[status.kind];
    return (
        <Box
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.5,
                bgcolor: palette.bg,
                color: palette.fg,
                fontFamily: MONO,
                fontSize: 11,
                fontWeight: 600,
                px: 1,
                py: 0.25,
                borderRadius: '9999px',
            }}
        >
            <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: palette.fg }} />
            {status.label}
        </Box>
    );
}

const COLUMNS = '1.4fr 1fr 0.7fr 1.2fr 1.4fr 0.9fr 0.9fr 80px';

const HEADER_SX = {
    fontSize: 11,
    fontWeight: 600,
    color: COLOR.text.secondary
};

export function CredentialsTable({ rows, onEdit, onDelete }: Props) {
    return (
        <Box
            sx={{
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                bgcolor: COLOR.bg.elevated,
                overflow: 'hidden',
            }}
        >
            <Box sx={{ overflowX: 'auto' }}>
                {/* Phones: no header, and each row wraps into a card — label +
                    actions on top, the other cells as chips underneath — so
                    Edit/Delete never sit behind a sideways scroll. */}
                <Box sx={{ minWidth: { xs: 0, md: 1100 } }}>
                    {/* Header row */}
                    <Box
                        sx={{
                            display: { xs: 'none', md: 'grid' },
                            gridTemplateColumns: COLUMNS,
                            alignItems: 'center',
                            gap: 2,
                            px: 2,
                            py: 1.5,
                            bgcolor: COLOR.neutral.bg,
                            borderBottom: `1px solid ${COLOR.border.base}`,
                        }}
                    >
                        <Typography sx={HEADER_SX}>Label</Typography>
                        <Typography sx={HEADER_SX}>Host</Typography>
                        <Typography sx={HEADER_SX}>Kind</Typography>
                        <Typography sx={HEADER_SX}>Scope</Typography>
                        <Typography sx={HEADER_SX}>Fingerprint</Typography>
                        <Typography sx={HEADER_SX}>Status</Typography>
                        <Typography sx={HEADER_SX}>Last used</Typography>
                        <Box />
                    </Box>

                    {rows.map((c) => {
                        const status = deriveStatus(c);
                        return (
                            <Box
                                key={c.id}
                                sx={{
                                    display: { xs: 'flex', md: 'grid' },
                                    flexWrap: 'wrap',
                                    gridTemplateColumns: COLUMNS,
                                    alignItems: 'center',
                                    gap: { xs: 1, md: 2 },
                                    px: 2,
                                    py: 2,
                                    borderBottom: `1px solid ${COLOR.border.base}`,
                                    '&:last-of-type': { borderBottom: 'none' },
                                    '&:hover': { bgcolor: COLOR.neutral.bg },
                                    transition: 'background 120ms ease',
                                }}
                            >
                                <Box
                                    sx={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 1,
                                        minWidth: 0,
                                        order: { xs: -2, md: 0 },
                                        flex: { xs: '1 1 calc(100% - 96px)', md: 'initial' },
                                    }}
                                >
                                    <Box
                                        sx={{
                                            width: 28,
                                            height: 28,
                                            borderRadius: '8px',
                                            bgcolor: COLOR.neutral.bg,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            flexShrink: 0,
                                        }}
                                    >
                                        <SspartIcon
                                            name='key'
                                            size={14}
                                            style={{
                                                color: COLOR.brand.fg
                                            }} />
                                    </Box>
                                    <Box sx={{ minWidth: 0 }}>
                                        <Typography
                                            sx={{
                                                fontSize: 13,
                                                fontWeight: 500,
                                                color: COLOR.text.primary,
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap',
                                            }}
                                        >
                                            {c.label}
                                        </Typography>
                                        <Typography
                                            sx={{
                                                fontFamily: MONO,
                                                fontSize: 11,
                                                color: COLOR.text.secondary,
                                            }}
                                        >
                                            cred-{c.id.slice(0, 4)}
                                        </Typography>
                                    </Box>
                                </Box>

                                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                                    {c.host === 'github' && (
                                        <SspartIcon
                                            name='branch'
                                            size={14}
                                            style={{
                                                color: COLOR.text.secondary
                                            }} />
                                    )}
                                    <Typography sx={{ fontSize: 13, color: COLOR.text.primary }}>
                                        {GIT_PROVIDER_LABELS[c.host]}
                                    </Typography>
                                </Box>

                                <Box
                                    sx={{
                                        display: 'inline-flex',
                                        px: 0.75,
                                        py: 0.25,
                                        bgcolor: COLOR.neutral.bg,
                                        borderRadius: '4px',
                                        fontFamily: MONO,
                                        fontSize: 10,
                                        fontWeight: 600,
                                        color: COLOR.text.secondary,
                                        letterSpacing: '0.04em',
                                        justifySelf: 'start',
                                    }}
                                >
                                    {c.kind === 'github_app' ? 'GitHub App' : 'PAT'}
                                </Box>

                                <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                                    {(c.scope || 'repo')
                                        .split(',')
                                        .map((s) => s.trim())
                                        .filter(Boolean)
                                        .map((s) => (
                                            <Box
                                                key={s}
                                                sx={{
                                                    px: 0.75,
                                                    py: 0.125,
                                                    bgcolor: COLOR.neutral.bg,
                                                    color: COLOR.text.secondary,
                                                    fontFamily: MONO,
                                                    fontSize: 11,
                                                    borderRadius: '4px',
                                                }}
                                            >
                                                {s}
                                            </Box>
                                        ))}
                                </Box>

                                <Typography
                                    sx={{
                                        maxWidth: '100%',
                                        fontFamily: MONO,
                                        fontSize: 12,
                                        color: COLOR.text.secondary,
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    {c.token_fingerprint}
                                </Typography>

                                <Box>
                                    <StatusChip status={status} />
                                </Box>

                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 11,
                                        color: COLOR.text.secondary,
                                    }}
                                >
                                    {relativeTime(c.last_used_at)}
                                </Typography>

                                <Box
                                    sx={{
                                        display: 'flex',
                                        justifyContent: 'flex-end',
                                        gap: 0.25,
                                        order: { xs: -1, md: 0 },
                                    }}
                                >
                                    <SspartIconButton
                                        icon={<SspartIcon
                                            name='edit'
                                            size={16}
                                            style={{
                                                color: COLOR.text.secondary
                                            }} />}
                                        label="Edit"
                                        size="small"
                                        onClick={() => onEdit(c.id)} />
                                    <CredentialRowMenu
                                        onEdit={() => onEdit(c.id)}
                                        onDelete={() => onDelete(c.id)}
                                    />
                                </Box>
                            </Box>
                        );
                    })}
                </Box>
            </Box>
        </Box>
    );
}
