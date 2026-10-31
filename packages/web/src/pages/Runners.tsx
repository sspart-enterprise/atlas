import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import type { IRunner } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useRevokeRunner, useRunners } from '../hooks/useRunners.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../theme/tokens.js';
import { NotFound } from './NotFound.js';

const CLIS = ['claude', 'copilot', 'gh', 'git'] as const;

function statusOf(r: IRunner): { label: string; color: 'success' | 'default' | 'error' } {
    if (r.revoked_at) return { label: 'Revoked', color: 'error' };
    return r.status === 'online' ? { label: 'Online', color: 'success' } : { label: 'Offline', color: 'default' };
}

function RunnerRow({ r, showUser }: { r: IRunner; showUser: boolean }) {
    const revoke = useRevokeRunner();
    const status = statusOf(r);
    const caps = r.capabilities;
    return (
        <TableRow data-testid={`runner-row-${r.name}`}>
            {showUser && <TableCell sx={{ fontSize: 13 }}>{r.user_display_name}</TableCell>}
            <TableCell>
                <Typography sx={{ fontSize: 13, fontWeight: 500 }}>{r.name}</Typography>
                <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>{r.hostname ?? '—'}</Typography>
            </TableCell>
            <TableCell>
                <Chip size="small" label={status.label} color={status.color} variant={status.color === 'default' ? 'outlined' : 'filled'} />
            </TableCell>
            <TableCell sx={{ fontSize: 13 }}>{r.os ?? '—'}</TableCell>
            <TableCell>
                {caps ? (
                    <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap' }}>
                        {caps.simulated && <Chip size="small" label="simulated" variant="outlined" />}
                        {CLIS.filter((c) => caps[c]).map((c) => (
                            <Chip key={c} size="small" label={c} variant="outlined" />
                        ))}
                    </Stack>
                ) : (
                    <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>Not connected yet</Typography>
                )}
                {caps?.gh && caps.logged_in.gh === false && (
                    <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.amber, mt: 0.5 }}>Your runner isn’t logged into GitHub</Typography>
                )}
            </TableCell>
            <TableCell sx={{ fontSize: 13 }}>
                {r.live_jobs.length === 0 ? (
                    <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>Idle</Typography>
                ) : (
                    r.live_jobs.map((j) => (
                        <Typography key={j.id} sx={{ fontSize: 12, fontFamily: TYPOGRAPHY.fontFamilyMono }}>
                            {j.type}
                        </Typography>
                    ))
                )}
            </TableCell>
            <TableCell sx={{ fontSize: 12, fontFamily: TYPOGRAPHY.fontFamilyMono }}>
                {r.last_seen_at ? new Date(r.last_seen_at).toLocaleString() : 'Never'}
            </TableCell>
            <TableCell align="right">
                {!r.revoked_at && (
                    <Button size="small" color="error" disabled={revoke.isPending} onClick={() => revoke.mutate(r.id)}>
                        Revoke
                    </Button>
                )}
            </TableCell>
        </TableRow>
    );
}

function AddRunner() {
    const origin = window.location.origin;
    const lines = [
        // npm 11 skips install scripts unless allowed; node-pty and esbuild need theirs.
        `npm i -g --allow-scripts=node-pty,esbuild ${origin}/runner/atlas-runner.tgz`,
        `atlas-runner configure --url ${origin} --name laptop --workspace <folder for clones and worktrees>`,
        'atlas-runner run --name laptop',
    ];
    return (
        <Paper variant="outlined" sx={{ p: 2.5, mb: 3 }}>
            <Typography sx={{ fontSize: 14, fontWeight: 600, mb: 1 }}>Add runner</Typography>
            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mb: 1.5 }}>
                A runner runs your Tasks on your machine with your own git, GitHub and Claude/Copilot logins. Configure it once, then
                start it whenever you want Atlas to work for you. Each name is one runner. Needs Node 22 or newer.
            </Typography>
            <Box
                component="pre"
                sx={{ m: 0, p: 1.5, bgcolor: 'action.hover', borderRadius: 1, fontFamily: TYPOGRAPHY.fontFamilyMono, fontSize: 12, overflowX: 'auto' }}
            >
                {lines.join('\n')}
            </Box>
            <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, mt: 1 }}>
                Configure prints a code: open the link it shows and approve it while signed in here. Agent steps run your real AI CLIs;
                start it with <Box component="code">ATLAS_AI_ENABLED=false</Box> only for a simulated dry run.
            </Typography>
        </Paper>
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
            <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                {error ? <Alert severity="error">{error.message}</Alert> : <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />}
            </Box>
        );
    }
    const online = runners.some((r) => r.status === 'online' && !r.revoked_at);
    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4, maxWidth: 1200 }}>
            <PageHeader
                icon="dns"
                title={scope === 'all' ? 'All runners' : 'My runners'}
                subtitle={
                    scope === 'all'
                        ? 'Every runner connected to this install, by person.'
                        : 'Queued Tasks you own run only on your runners. With none online, they wait.'
                }
            />
            {scope === 'mine' && <AddRunner />}
            {scope === 'mine' && !online && (
                <Alert severity="info" sx={{ mb: 2 }}>
                    No runner online. Start <Box component="code">atlas-runner run</Box> on your machine.
                </Alert>
            )}
            {runners.length > 0 && (
                <Table size="small" aria-label="Runners">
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
                            <RunnerRow key={r.id} r={r} showUser={scope === 'all'} />
                        ))}
                    </TableBody>
                </Table>
            )}
        </Box>
    );
}
