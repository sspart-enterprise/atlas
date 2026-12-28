import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Link from '@mui/material/Link';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { Link as RouterLink } from 'react-router-dom';
import type { IRunner } from '@atlas/shared';
import { ConfirmActionModal } from '../components/ConfirmActionModal.js';
import { PageHeader } from '../components/PageHeader.js';
import { EmptyState } from '../components/EmptyState.js';
import { RUNNER_INSTALL_COMMANDS_ID, RunnerInstallCommands, runnerInstallLines } from '../components/RunnerInstallCommands.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useRevokeRunner, useRunners, useUpdateRunner } from '../hooks/useRunners.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { RUNNER_LABELS_HELP, RUNNER_LABELS_RULE, formatRunnerLabels, parseRunnerLabels, runnerLabelsValid } from '../utils/runnerLabels.js';
import { NotFound } from './NotFound.js';
import { SspartButton } from '@sspart/ui/button';

const CLIS = ['claude', 'copilot', 'codex', 'gemini', 'opencode', 'gh', 'glab', 'git'] as const;

function statusOf(r: IRunner): { label: string; color: 'success' | 'default' | 'error' } {
    if (r.revoked_at) return { label: 'Revoked', color: 'error' };
    return r.status === 'online' ? { label: 'Online', color: 'success' } : { label: 'Offline', color: 'default' };
}

/** Org admins only: labels steer workflows to this runner; Tasks at once is `max_parallel_jobs`. */
function EditRunnerDialog({ r, onClose }: { r: IRunner; onClose: () => void }) {
    const update = useUpdateRunner();
    const [labelsText, setLabelsText] = useState(formatRunnerLabels(r.labels));
    const [slots, setSlots] = useState(String(r.max_parallel_jobs));
    const labels = parseRunnerLabels(labelsText);
    const labelsBad = !runnerLabelsValid(labels);
    const n = Number(slots);
    const slotsBad = !Number.isInteger(n) || n < 1 || n > 32;
    return (
        <Dialog open onClose={onClose} fullWidth maxWidth="xs">
            <DialogTitle>Edit runner {r.name}</DialogTitle>
            <DialogContent>
                <Stack spacing={1} sx={{ pt: 0.5 }}>
                    {update.error && <Alert severity="error">{update.error.message}</Alert>}
                    <TextField
                        label="Labels"
                        size="small"
                        value={labelsText}
                        onChange={(e) => setLabelsText(e.target.value)}
                        error={labelsBad}
                        helperText={labelsBad ? RUNNER_LABELS_RULE : RUNNER_LABELS_HELP}
                    />
                    <TextField
                        label="Tasks at once"
                        type="number"
                        size="small"
                        value={slots}
                        onChange={(e) => setSlots(e.target.value)}
                        error={slotsBad}
                        helperText={slotsBad ? 'A whole number from 1 to 32' : 'Queued Tasks this runner works on at the same time'}
                        slotProps={{ htmlInput: { min: 1, max: 32, step: 1 } }}
                    />
                </Stack>
            </DialogContent>
            <DialogActions>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Cancel</SspartButton>
                <SspartButton
                    disabled={labelsBad || slotsBad || update.isPending}
                    onClick={() => update.mutate({ id: r.id, data: { labels, max_parallel_jobs: n } }, { onSuccess: onClose })}>
                    Save
                </SspartButton>
            </DialogActions>
        </Dialog>
    );
}

function RunnerRow({ r, scope }: { r: IRunner; scope: 'mine' | 'all' }) {
    const revoke = useRevokeRunner();
    const [editing, setEditing] = useState(false);
    const [confirmRevoke, setConfirmRevoke] = useState(false);
    const status = statusOf(r);
    const caps = r.capabilities;
    return (
        <TableRow data-testid={`runner-row-${r.name}`}>
            {scope === 'all' && (
                <TableCell sx={{ fontSize: 13 }}>{r.user_id === null ? <Chip size="small" label="Shared" color="primary" /> : r.user_display_name}</TableCell>
            )}
            <TableCell>
                <Link component={RouterLink} to={`/runners/${r.id}`} underline="hover" sx={{ fontSize: 13, fontWeight: 500 }}>
                    {r.name}
                </Link>
                <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, overflowWrap: 'anywhere' }}>{r.hostname ?? '—'}</Typography>
                {r.labels.length > 0 && (
                    <Stack direction="row" spacing={0.25} sx={{ flexWrap: 'wrap', mt: 0.25 }}>
                        {r.labels.map((l) => (
                            <Chip key={l} size="small" label={l} variant="outlined" />
                        ))}
                    </Stack>
                )}
            </TableCell>
            <TableCell>
                <Chip size="small" label={status.label} color={status.color} variant={status.color === 'default' ? 'outlined' : 'filled'} />
            </TableCell>
            <TableCell sx={{ fontSize: 13 }}>{r.os ?? '—'}</TableCell>
            <TableCell>
                {caps ? (
                    <Stack direction="row" spacing={0.25} sx={{ flexWrap: 'wrap' }}>
                        {caps.simulated && <Chip size="small" label="simulated" variant="outlined" />}
                        {CLIS.filter((c) => caps[c]).map((c) => (
                            <Chip key={c} size="small" label={c} variant="outlined" />
                        ))}
                    </Stack>
                ) : (
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>Not connected yet</Typography>
                )}
                {caps?.gh && caps.logged_in.gh === false && (
                    <Typography sx={{ fontSize: 12, color: COLOR.warning.fg, mt: 0.25 }}>Your runner isn’t logged into GitHub</Typography>
                )}
                {caps?.glab && caps.logged_in.glab === false && (
                    <Typography sx={{ fontSize: 12, color: COLOR.warning.fg, mt: 0.25 }}>Your runner isn’t logged into GitLab</Typography>
                )}
            </TableCell>
            <TableCell sx={{ fontSize: 13 }}>
                {r.live_jobs.length === 0 ? (
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>Idle</Typography>
                ) : (
                    r.live_jobs.map((j) => (
                        <Typography key={j.id} sx={{ fontSize: 12, fontFamily: font.mono }}>
                            {j.type}
                        </Typography>
                    ))
                )}
            </TableCell>
            <TableCell sx={{ fontSize: 12, fontFamily: font.mono }}>
                {r.last_seen_at ? new Date(r.last_seen_at).toLocaleString() : 'Never'}
            </TableCell>
            <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                {scope === 'all' && !r.revoked_at && (
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        size="small"
                        onClick={() => setEditing(true)}>
                        Edit
                    </SspartButton>
                )}
                {!r.revoked_at && (
                    <SspartButton
                        tone='error'
                        variant='ghost'
                        size="small"
                        disabled={revoke.isPending}
                        onClick={() => setConfirmRevoke(true)}>
                        Revoke
                    </SspartButton>
                )}
                <ConfirmActionModal
                    open={confirmRevoke}
                    title={`Revoke ${r.name}?`}
                    body="It disconnects now and its jobs stop. To use the machine again, run atlas-runner configure there and approve it again."
                    confirmLabel="Revoke runner"
                    tone="destructive"
                    busy={revoke.isPending}
                    onCancel={() => setConfirmRevoke(false)}
                    onConfirm={() => {
                        setConfirmRevoke(false);
                        revoke.mutate(r.id);
                    }}
                />
                {editing && <EditRunnerDialog r={r} onClose={() => setEditing(false)} />}
            </TableCell>
        </TableRow>
    );
}

function AddRunner() {
    return (
        <Paper variant="outlined" sx={{ p: 1.25, mb: 1.5 }}>
            <Typography sx={{ fontSize: 14, fontWeight: 600, mb: 0.5 }}>Add runner</Typography>
            <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, mb: 0.75 }}>
                A runner runs your Tasks on your machine with your own git, GitHub and AI CLI logins. Configure it once, then
                start it whenever you want Atlas to work for you. Each name is one runner. Needs Node 22 or newer.
            </Typography>
            <RunnerInstallCommands />
            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.5 }}>
                Configure asks for the rest, checks git, gh and your AI CLI, then prints a code: open the link it shows and approve it
                as yourself while signed in here. It offers to start the runner; later, start it with{' '}
                <Box component="code">atlas-runner run --name &lt;name&gt;</Box>. Agent steps run your real AI CLIs;
                start it with <Box component="code">ATLAS_AI_ENABLED=false</Box> only for a simulated dry run.
            </Typography>
        </Paper>
    );
}

const ADD_SHARED_RUNNER_ID = 'add-shared-runner';

function AddSharedRunner() {
    return (
        <Paper id={ADD_SHARED_RUNNER_ID} variant="outlined" sx={{ p: 1.25, mb: 1.5 }}>
            <Typography sx={{ fontSize: 14, fontWeight: 600, mb: 0.5 }}>Add a shared runner</Typography>
            <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                A shared runner keeps Tasks moving when their owner’s machine is off. Install it on an always-on machine (Docker or systemd:
                see the install guide, section 6), then open the link it prints and tick “Shared runner”. Turn it on per project under
                Project → Members.
            </Typography>
        </Paper>
    );
}

const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });

function NoRunners({ scope }: { scope: 'mine' | 'all' }) {
    if (scope === 'all') {
        return (
            <EmptyState
                icon="dns"
                title="No runners connected"
                description="People add their own runners from My runners. A shared runner keeps Tasks moving when their machines are off. The install guide (docs/guide/install.md, section 6) covers Docker and systemd."
                actions={
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        onClick={() => scrollTo(ADD_SHARED_RUNNER_ID)}>
                        Add a shared runner
                    </SspartButton>
                }
            />
        );
    }
    return (
        <EmptyState
            icon="dns"
            title="No runners yet"
            description="A runner does the work on your machine, with your own git, CLI logins and toolchains."
            actions={
                <SspartButton
                    onClick={() => {
                        scrollTo(RUNNER_INSTALL_COMMANDS_ID);
                        navigator.clipboard?.writeText(runnerInstallLines().join('\n')).catch(() => undefined);
                    }}>
                    Copy install commands
                </SspartButton>
            }
        />
    );
}

/** `/runners` (My runners) and `/admin/runners` (every runner, admins only) —. */
export function Runners({ scope = 'mine' }: { scope?: 'mine' | 'all' }) {
    useSetPageTitle(scope === 'all' ? 'All runners' : 'My runners');
    const me = useCurrentUser();
    const { data: runners, isLoading, error } = useRunners(scope);

    if (scope === 'all' && me && me.org_role !== 'admin') return <NotFound />;
    if (isLoading || !runners) {
        return (
            <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                {error ? <Alert severity="error">{error.message}</Alert> : <CircularProgress size={32} sx={{ color: COLOR.brand.fg }} />}
            </Box>
        );
    }
    const online = runners.some((r) => r.status === 'online' && !r.revoked_at);
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="dns"
                title={scope === 'all' ? 'All runners' : 'My runners'}
                subtitle={
                    scope === 'all'
                        ? 'Every runner connected to this install: each person’s, and shared runners with no owner.'
                        : 'Queued Tasks you own run on your runners first. With none free, they wait, or run on a shared runner if the project allows it.'
                }
            />
            {scope === 'mine' ? <AddRunner /> : <AddSharedRunner />}
            {scope === 'mine' && !online && runners.length > 0 && (
                <Alert severity="info" sx={{ mb: 1 }}>
                    No runner online. Start <Box component="code">atlas-runner run</Box> on your machine.
                </Alert>
            )}
            {runners.length === 0 && <NoRunners scope={scope} />}
            {runners.length > 0 && (
                <Box sx={{ overflowX: 'auto' }}>
    <Table size="small" aria-label="Runners" sx={{ '& th': { whiteSpace: 'nowrap' } }}>
                        <TableHead>
                            <TableRow>
                                {scope === 'all' && <TableCell>Person</TableCell>}
                                <TableCell>Runner</TableCell>
                                <TableCell>Status</TableCell>
                                <TableCell>OS</TableCell>
                                <TableCell>CLIs found</TableCell>
                                <TableCell>Current jobs</TableCell>
                                <TableCell>Last seen</TableCell>
                                <TableCell />
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {runners.map((r) => (
                                <RunnerRow key={r.id} r={r} scope={scope} />
                            ))}
                        </TableBody>
                    </Table>
</Box>
            )}
        </Box>
    );
}
