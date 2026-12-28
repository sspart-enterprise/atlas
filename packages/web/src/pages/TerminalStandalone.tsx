import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Card from '@mui/material/Card';
import CardActionArea from '@mui/material/CardActionArea';
import CardContent from '@mui/material/CardContent';
import CircularProgress from '@mui/material/CircularProgress';
import Tooltip from '@mui/material/Tooltip';
import AddRounded from '@mui/icons-material/AddRounded';
import KeyRounded from '@mui/icons-material/KeyRounded';
import type { ICliSession, CliSessionStatus } from '@atlas/shared';
import { cliIcon } from '../utils/cliIcons.js';
import { useCliSessions } from '../hooks/useCliSessions.js';
import { useCredentials } from '../hooks/useCredentials.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { EmptyState } from '../components/EmptyState.js';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';
import { StartStandaloneSessionDialog } from '../components/StartStandaloneSessionDialog.js';
import { sessionDetailUrl } from '../utils/cliSessionRouting.js';
import { formatCostUsd } from '../utils/formatCost.js';
import { PageHeader } from '../components/PageHeader.js';

// Standalone terminals — PTYs the Owner opened directly on a folder, with no
// project, no worktree and no Atlas scaffolding. Deliberately its own page
// rather than a filter on /terminal: none of that page's axes (project,
// branch, item) exist here, and the two are independent channels.

const MONO_FONT = '"JetBrains Mono", monospace';

const STATUS_COLOUR: Record<CliSessionStatus, 'success' | 'warning' | 'default' | 'error'> = {
    active: 'success',
    paused: 'warning',
    closed: 'default',
    errored: 'error',
};

function relativeAgo(iso: string): string {
    const diff = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(diff) || diff < 0) return '';
    const mins = Math.floor(diff / 60_000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}

export function TerminalStandalone() {
    useSetPageTitle('Standalone terminals');
    const navigate = useNavigate();
    const toast = useToast();
    const { data: sessions = [], isLoading } = useCliSessions({ standalone: true });
    const { data: credentials = [] } = useCredentials();
    const [dialogOpen, setDialogOpen] = useState(false);

    const credentialLabelById = useMemo(() => {
        const m = new Map<string, string>();
        credentials.forEach((c) => m.set(c.id, c.label));
        return m;
    }, [credentials]);

    const counts = useMemo(() => {
        let active = 0;
        let paused = 0;
        let spend = 0;
        sessions.forEach((s) => {
            if (s.status === 'active') active += 1;
            if (s.status === 'paused') paused += 1;
            spend += s.total_cost_usd ?? 0;
        });
        return { active, paused, spend };
    }, [sessions]);

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="folder_open"
                title="Standalone"
                subtitle={
                    <>
                        {sessions.length} sessions · {counts.active} active · {counts.paused} paused
                        · {formatCostUsd(counts.spend)} spent
                    </>
                }
                actions={
                    <>
                        <Button
                            variant="contained"
                            startIcon={<AddRounded />}
                            onClick={() => setDialogOpen(true)}
                            sx={{
                                textTransform: 'none',
                                fontWeight: 600,
                                background: COLOR.brand.fill,
                                '&:hover': { background: COLOR.brand.fillHover },
                            }}
                        >
                            Open folder
                        </Button>
                    </>
                }
            />

            <Box sx={{ mt: 3 }}>
                {isLoading ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                        <CircularProgress />
                    </Box>
                ) : sessions.length === 0 ? (
                    <NoTerminals onStart={() => setDialogOpen(true)} />
                ) : (
                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: {
                                xs: '1fr',
                                sm: '1fr 1fr',
                                lg: 'repeat(3, 1fr)',
                            },
                            gap: 3,
                        }}
                    >
                        {sessions.map((s) => (
                            <StandaloneSessionCard
                                key={s.id}
                                session={s}
                                credentialLabel={
                                    s.credential_id
                                        ? (credentialLabelById.get(s.credential_id) ??
                                          s.credential_id)
                                        : null
                                }
                                onOpen={() => navigate(sessionDetailUrl(s))}
                            />
                        ))}
                    </Box>
                )}
            </Box>

            <StartStandaloneSessionDialog
                open={dialogOpen}
                onClose={() => setDialogOpen(false)}
                onCreated={(created) => {
                    setDialogOpen(false);
                    toast.show({ message: `Terminal "${created.title}" opened` });
                    navigate(`/terminal/${created.id}`);
                }}
            />
        </Box>
    );
}

function NoTerminals({ onStart }: { onStart: () => void }) {
    return (
        <EmptyState
            icon="folder_open"
            variant="dashed"
            title="No standalone terminals yet"
            description="Open your AI CLI in any folder on your runner, outside a project."
            actions={
                <Button
                    variant="contained"
                    startIcon={<AddRounded />}
                    onClick={onStart}
                    sx={{ textTransform: 'none' }}
                >
                    New terminal
                </Button>
            }
        />
    );
}

interface StandaloneSessionCardProps {
    session: ICliSession;
    credentialLabel: string | null;
    onOpen: () => void;
}

function StandaloneSessionCard({ session, credentialLabel, onOpen }: StandaloneSessionCardProps) {
    const CliIcon = cliIcon(session.cli);
    const folder = session.worktree_path ?? '';
    return (
        <Card
            sx={{
                height: 200,
                display: 'flex',
                transition: 'transform 150ms ease, box-shadow 150ms ease',
                '&:hover': { transform: 'translateY(-2px)' },
            }}
        >
            <CardActionArea onClick={onOpen} sx={{ height: '100%', alignItems: 'stretch' }}>
                <CardContent
                    sx={{
                        height: '100%',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 0.75,
                    }}
                >
                    <Stack
                        direction="row"
                        spacing={0.75}
                        sx={{
                            alignItems: 'center',
                            minWidth: 0,
                        }}
                    >
                        <Box
                            sx={{
                                width: 28,
                                height: 28,
                                borderRadius: '6px',
                                background: COLOR.brand.bg,
                                color: COLOR.brand.fg,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0,
                            }}
                        >
                            <CliIcon sx={{ fontSize: 18 }} />
                        </Box>
                        <Typography variant='subtitle2' noWrap sx={{ flex: 1, minWidth: 0 }} component='h6'>
                            {session.title}
                        </Typography>
                    </Stack>

                    <Stack
                        direction="row"
                        spacing={0.5}
                        sx={{
                            alignItems: 'center',
                            flexWrap: 'wrap',
                        }}
                    >
                        <Chip
                            size="small"
                            label={session.status}
                            color={STATUS_COLOUR[session.status]}
                            sx={{ textTransform: 'capitalize' }}
                        />
                        <Chip
                            size="small"
                            label={session.cli}
                            variant="outlined"
                            sx={{ textTransform: 'capitalize' }}
                        />
                        <Chip
                            size="small"
                            variant="outlined"
                            icon={<KeyRounded sx={{ fontSize: 14 }} />}
                            label={credentialLabel ?? 'machine git config'}
                        />
                    </Stack>

                    <Box sx={{ mt: 'auto', minWidth: 0 }}>
                        {/* The folder is the identity of a standalone session, and
                            the meaningful end of a long path is the tail — so the
                            ellipsis goes on the left, not MUI's default right. */}
                        <Tooltip title={folder}>
                            <Typography
                                variant='caption'
                                noWrap
                                sx={{
                                    color: 'text.secondary',
                                    fontFamily: MONO_FONT,
                                    fontSize: 12,
                                    direction: 'rtl',
                                    textAlign: 'left',
                                }}
                                component='p'>
                                {folder}
                            </Typography>
                        </Tooltip>
                        <Typography
                            variant='caption'
                            noWrap
                            sx={{
                                color: 'text.secondary',
                                fontSize: 12,
                                mt: 0.25,
                            }}
                            component='p'>
                            {session.model}
                            {session.total_cost_usd != null
                                ? ` · ${formatCostUsd(session.total_cost_usd)}`
                                : ''}
                        </Typography>
                        <Typography
                            variant='caption'
                            noWrap
                            sx={{
                                fontSize: 11,
                                mt: 0.25,
                                color: COLOR.text.secondary,
                            }}
                            component='p'>
                            last active {relativeAgo(session.last_active_at)}
                        </Typography>
                    </Box>
                </CardContent>
            </CardActionArea>
        </Card>
    );
}
