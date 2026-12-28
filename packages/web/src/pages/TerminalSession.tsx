import { useEffect } from 'react';
import { useNavigate, useParams, Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import IconButton from '@mui/material/IconButton';
import Chip from '@mui/material/Chip';
import Tooltip from '@mui/material/Tooltip';
import CircularProgress from '@mui/material/CircularProgress';
import Alert from '@mui/material/Alert';
import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';
import type { CliSessionStatus } from '@atlas/shared';
import { useCliSession } from '../hooks/useCliSessions.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useToast } from '../hooks/useToast.js';
import { TerminalXterm } from '../components/TerminalXterm.js';
import { TerminalSessionControls } from '../components/TerminalSessionControls.js';
import { COLOR } from '../theme/colors.js';
import { Breadcrumb } from '../components/Breadcrumb.js';
import { PAGE_TITLE_SX } from '../components/PageHeader.js';
import { isTerminalStatus } from '../utils/cliSessionRouting.js';

const STATUS_COLOUR: Record<CliSessionStatus, 'success' | 'warning' | 'default' | 'error'> = {
    active: 'success',
    paused: 'warning',
    closed: 'default',
    errored: 'error',
};

export function TerminalSession() {
    useSetPageTitle('Terminal Session');
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const toast = useToast();

    const { data: session, isLoading, isError } = useCliSession(id);

    // Closed/errored sessions belong on the transcript-history view; the live
    // view has no useful state for them. Mirror TerminalHistory's redirect-
    // when-live guard so direct bookmarks / "Open in single view" links route
    // to the right surface regardless of how the user arrived. Narrowed to
    // session?.status so a TanStack refetch (which produces a new session
    // object on every poll) does not re-fire history.replace().
    useEffect(() => {
        if (id && session && isTerminalStatus(session.status)) {
            navigate(`/terminal/${id}/history`, { replace: true });
        }
    }, [id, session?.status, navigate]);

    if (!id) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
                <Alert severity="error">Missing session id.</Alert>
            </Box>
        );
    }

    if (isLoading) {
        return (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                <CircularProgress />
            </Box>
        );
    }

    if (isError || !session) {
        return (
            <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
                <Alert severity="error">
                    Session not found or no longer accessible.{' '}
                    <RouterLink to="/terminal">Back to sessions.</RouterLink>
                </Alert>
            </Box>
        );
    }

    // Terminal-state sessions are redirected to /history by the effect above;
    // returning null here avoids a one-tick flicker where the closed-state
    // alerts would otherwise paint before the redirect fires.
    if (isTerminalStatus(session.status)) return null;

    const sessionLive = session.status === 'active';

    function copySessionId() {
        /* v8 ignore next -- the Copy button only renders when claude_session_id is set */
        if (!session?.claude_session_id) return;
        try {
            void navigator.clipboard.writeText(session.claude_session_id);
            toast.show({ message: 'Session id copied' });
        } catch {
            toast.show({ message: 'Clipboard write blocked by browser' });
        }
    }

    return (
        <Box
            sx={{
                display: 'flex',
                flexDirection: 'column',
                height: 'calc(100vh - 64px)',
                px: { xs: 1.5, md: 4 },
                py: 2,
                gap: 1,
            }}
        >
            <Box>
                <Breadcrumb
                    items={[{ label: 'Terminal', to: '/terminal' }, { label: session.title }]}
                />
                <Stack
                    direction="row"
                    spacing={0.75}
                    sx={{
                        alignItems: 'center',
                    }}
                >
                    <Typography
                        variant='h3'
                        sx={{ ...PAGE_TITLE_SX, flex: 1, minWidth: 0 }}
                        noWrap
                        component='h1'>
                        {session.title}
                    </Typography>
                    <Chip
                        size="small"
                        label={session.cli}
                        variant="outlined"
                        sx={{ textTransform: 'capitalize' }}
                        data-testid="session-cli-chip"
                    />
                    <Chip
                        size="small"
                        label={session.status}
                        color={STATUS_COLOUR[session.status]}
                        data-testid="session-status-chip"
                    />
                    {session.item_id ? (
                        <Chip
                            size="small"
                            variant="outlined"
                            label={session.item_id}
                            data-testid="session-item-chip"
                            sx={{ fontFamily: 'monospace' }}
                        />
                    ) : null}
                </Stack>
            </Box>

            <Stack
                direction="row"
                spacing={1.5}
                sx={{
                    alignItems: 'center',
                    px: 1,
                    py: 0.75,
                    borderRadius: 1,
                    background: COLOR.bg.elevated,
                    border: `1px solid ${COLOR.border.base}`,
                    flexWrap: 'wrap',
                }}
            >
                <HeaderField label="Branch" value={session.worktree_branch ?? '—'} />
                <HeaderField label="Model" value={session.model} />
                {session.claude_session_id ? (
                    <HeaderField
                        label="Session id"
                        value={session.claude_session_id}
                        onCopy={copySessionId}
                        monospace
                    />
                ) : (
                    <HeaderField label="Session id" value="—" monospace />
                )}
                <Box sx={{ flex: 1 }} />
                {/* TerminalSessionControls owns the "Session stopped + branch
                 * pushed" toast; we used to fire it from this page too, which
                 * produced a duplicate toast on every Stop. */}
                <TerminalSessionControls session={session} />
            </Stack>

            <TerminalXterm sessionId={id} sessionLive={sessionLive} />
        </Box>
    );
}

function HeaderField({
    label,
    value,
    onCopy,
    monospace,
}: {
    label: string;
    value: string;
    onCopy?: () => void;
    monospace?: boolean;
}) {
    return (
        <Stack spacing={0} sx={{ minWidth: 0, maxWidth: 260 }}>
            <Typography
                variant='caption2'
                sx={{
                    color: 'text.secondary',
                }}
            >
                {label}
            </Typography>
            <Stack
                direction="row"
                spacing={0.25}
                sx={{
                    alignItems: 'center',
                }}
            >
                <Typography
                    variant='caption'
                    noWrap
                    sx={{
                        fontFamily: monospace
                            ? 'Cascadia Code, Menlo, Consolas, monospace'
                            : undefined,
                        fontWeight: 500,
                    }}
                    component='p'>
                    {value}
                </Typography>
                {onCopy && (
                    <Tooltip title="Copy">
                        <IconButton size="small" onClick={onCopy}>
                            <ContentCopyRounded sx={{ fontSize: 14 }} />
                        </IconButton>
                    </Tooltip>
                )}
            </Stack>
        </Stack>
    );
}
