import { useEffect, useState, type ReactNode } from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import Box from '@mui/material/Box';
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
import { RUNNER_PROBED_TOOLS, type IRunnerCapabilities } from '@atlas/shared';
import { AtlasApiError } from '../api/api.js';
import type { CliFixCommands, RunnerDetail as IRunnerDetailView } from '../api/runner-env.js';
import { Breadcrumb } from '../components/Breadcrumb.js';
import { CloneStatusChip } from '../components/CloneStatusChip.js';
import { PAGE_TITLE_SX } from '../components/PageHeader.js';
import { PageTitleIcon } from '../components/PageTitleIcon.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useProbeRunner, useRunner, useUpdateOwnRunnerLabels } from '../hooks/useRunnerDetail.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { itemPath } from '../utils/itemPath.js';
import { RUNNER_LABELS_HELP, RUNNER_LABELS_RULE, formatRunnerLabels, parseRunnerLabels, runnerLabelsValid } from '../utils/runnerLabels.js';
import { WorkflowRunStatusChip } from './workflows/WorkflowRunStatusChip.js';
import { NotFound } from './NotFound.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';
import { SspartBadge } from '@sspart/ui/data';

const RECHECK_TIMEOUT_MS = 60_000;
const MONO = { fontFamily: font.mono, fontSize: 12 } as const;
const MUTED = { fontSize: 13, color: COLOR.text.secondary } as const;

const CLIS: Array<{ id: keyof CliFixCommands; label: string }> = [
    { id: 'claude', label: 'Claude Code' },
    { id: 'codex', label: 'Codex' },
    { id: 'copilot', label: 'Copilot' },
    { id: 'gemini', label: 'Gemini' },
    { id: 'opencode', label: 'OpenCode' },
    { id: 'gh', label: 'GitHub CLI' },
    { id: 'glab', label: 'GitLab CLI' },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <Paper variant="outlined" component="section" sx={{ p: 1.25, mb: 1.5 }}>
            <Typography component="h2" sx={{ fontSize: 15, fontWeight: 600, mb: 0.75 }}>
                {title}
            </Typography>
            {children}
        </Paper>
    );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
    return (
        <TableRow>
            <TableCell component="th" scope="row" sx={{ ...MUTED, width: 180, borderBottom: 'none', py: 0.25, pl: 0 }}>
                {label}
            </TableCell>
            <TableCell sx={{ fontSize: 13, borderBottom: 'none', py: 0.25 }}>{children}</TableCell>
        </TableRow>
    );
}

function LoginCell({ caps, cli, commands }: { caps: IRunnerCapabilities; cli: keyof CliFixCommands; commands: CliFixCommands }) {
    if (!caps[cli]) return <>—</>;
    const state = caps.logged_in[cli];
    if (state === true) return <>Logged in</>;
    if (state === false) {
        return (
            <>
                Not logged in. On this machine run <Box component="code" sx={MONO}>{commands[cli].login}</Box>
            </>
        );
    }
    return <Box component="span" sx={{ color: COLOR.text.secondary }}>Login not checked</Box>;
}

function LabelsEditor({ r, onDone }: { r: IRunnerDetailView; onDone: () => void }) {
    const update = useUpdateOwnRunnerLabels(r.id);
    const [text, setText] = useState(formatRunnerLabels(r.labels));
    const labels = parseRunnerLabels(text);
    const bad = !runnerLabelsValid(labels);
    return (
        <Stack spacing={0.75} sx={{ maxWidth: 420 }}>
            {update.error && <SspartAlert tone="error">{update.error.message}</SspartAlert>}
            <TextField
                label="Labels"
                size="small"
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                error={bad}
                helperText={bad ? RUNNER_LABELS_RULE : RUNNER_LABELS_HELP}
            />
            <Stack direction="row" spacing={0.5}>
                <SspartButton
                    size="small"
                    disabled={bad || update.isPending}
                    onClick={() => update.mutate(labels, { onSuccess: onDone })}>
                    Save
                </SspartButton>
                <SspartButton tone='neutral' variant='ghost' size="small" onClick={onDone}>
                    Cancel
                </SspartButton>
            </Stack>
        </Stack>
    );
}

/** `/runners/:id`: what one runner has (CLIs, toolchains, env keys), its clones and recent runs. */
export function RunnerDetail() {
    const { id = '' } = useParams();
    const me = useCurrentUser();
    // The probed_at the runner had when Re-check was pressed: "Checking…" until it changes.
    const [checkingFrom, setCheckingFrom] = useState<string | null>(null);
    const [editing, setEditing] = useState(false);
    const [timedOut, setTimedOut] = useState(false);
    const { data: r, error, isLoading } = useRunner(id, checkingFrom !== null);
    const probe = useProbeRunner(id);
    useSetPageTitle(r?.name ?? 'Runner');

    const probedAt = r?.capabilities?.probed_at ?? '';
    const checking = checkingFrom !== null && probedAt === checkingFrom && r?.status === 'online';
    useEffect(() => {
        if (checkingFrom !== null && !checking && r) setCheckingFrom(null);
    }, [checkingFrom, checking, r]);
    // A runner that never answers (an older version, a hung probe) must not leave "Checking…" forever.
    useEffect(() => {
        if (!checking) return;
        const t = setTimeout(() => {
            setCheckingFrom(null);
            setTimedOut(true);
        }, RECHECK_TIMEOUT_MS);
        return () => clearTimeout(t);
    }, [checking]);

    if (error instanceof AtlasApiError && error.status === 404) return <NotFound />;
    if (isLoading || !r) {
        return (
            <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                {error ? <SspartAlert tone="error">{error.message}</SspartAlert> : <SspartSpinner inline />}
            </Box>
        );
    }

    const isOwner = !!me && r.user_id === me.id;
    const caps = r.capabilities;
    const online = r.status === 'online' && !r.revoked_at;
    const status = r.revoked_at ? 'Revoked' : online ? 'Online' : 'Offline';
    const extras = caps ? Object.keys(caps.tools).filter((t) => !(RUNNER_PROBED_TOOLS as readonly string[]).includes(t)) : [];
    const tools = [...RUNNER_PROBED_TOOLS, ...extras.sort()];

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <Breadcrumb items={[isOwner ? { label: 'My runners', to: '/runners' } : { label: 'All runners', to: '/admin/runners' }, { label: r.name }]} />
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.75, mb: 2 }}>
                <Typography variant='h3' sx={{ ...PAGE_TITLE_SX, mr: 'auto' }} component='h1'>
                    <PageTitleIcon name="dns" />
                    {r.name}
                </Typography>
                <SspartBadge tone={online ? 'success' : r.revoked_at ? 'error' : 'neutral'}>{status}</SspartBadge>
                {online && (
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        disabled={checking || probe.isPending}
                        onClick={() => {
                            setTimedOut(false);
                            probe.mutate(undefined, { onSuccess: () => setCheckingFrom(probedAt) });
                        }}>
                        {checking ? 'Checking…' : 'Re-check'}
                    </SspartButton>
                )}
                {isOwner && !r.revoked_at && !editing && (
                    <SspartButton tone='neutral' variant='outline' onClick={() => setEditing(true)}>
                        Edit labels
                    </SspartButton>
                )}
            </Stack>
            {timedOut && (
                <Box
                    sx={{
                        mb: 1.5
                    }}>
                    <SspartAlert tone="warning" onClose={() => setTimedOut(false)}>The runner did not answer within 60 seconds. Make sure it runs the latest atlas-runner, then press Re-check again.
                                        </SspartAlert>
                </Box>
            )}
            {probe.error && (
                <Box
                    sx={{
                        mb: 1.5
                    }}>
                    <SspartAlert tone="error">
                        {probe.error.message}
                    </SspartAlert>
                </Box>
            )}

            <Section title="Machine">
                <Table size="small" aria-label="Machine">
                    <TableBody>
                        <Row label="OS">{[r.os ?? '—', caps?.arch].filter(Boolean).join(' · ')}</Row>
                        <Row label="Hostname">{r.hostname ?? '—'}</Row>
                        <Row label="Runner version">{r.version ?? '—'}</Row>
                        <Row label="Workspace">
                            <Box component="span" sx={MONO}>
                                {r.workspace_path ?? '—'}
                            </Box>
                        </Row>
                        <Row label="Tasks at once">{r.max_parallel_jobs}</Row>
                        <Row label="Last seen">{r.last_seen_at ? new Date(r.last_seen_at).toLocaleString() : 'Never'}</Row>
                        <Row label="Last checked">
                            {probedAt ? new Date(probedAt).toLocaleString() : 'Not reported: start this runner once with the new version'}
                        </Row>
                    </TableBody>
                </Table>
            </Section>

            <Section title="AI CLIs">
                {caps ? (
                    <Table size="small" aria-label="AI CLIs">
                        <TableHead>
                            <TableRow>
                                <TableCell>CLI</TableCell>
                                <TableCell>Version</TableCell>
                                <TableCell>Login</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {CLIS.map((c) => (
                                <TableRow key={c.id}>
                                    <TableCell sx={{ fontSize: 13 }}>{c.label}</TableCell>
                                    <TableCell sx={MONO}>{caps[c.id] ? (caps.versions[c.id] ?? 'Found') : 'Not found'}</TableCell>
                                    <TableCell sx={{ fontSize: 13 }}>
                                        <LoginCell caps={caps} cli={c.id} commands={r.cli_commands} />
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                ) : (
                    <Typography sx={MUTED}>Not connected yet.</Typography>
                )}
            </Section>

            <Section title="Toolchains">
                <Table size="small" aria-label="Toolchains">
                    <TableBody>
                        {tools.map((t) => (
                            <Row key={t} label={t}>
                                <Box component="span" sx={MONO}>
                                    {/* Same test as dispatch: present when probed, even with an empty version line (review M4). */}
                                    {caps && Object.hasOwn(caps.tools, t) ? caps.tools[t] || 'Found' : 'Not found'}
                                </Box>
                            </Row>
                        ))}
                    </TableBody>
                </Table>
                <Typography sx={{ ...MUTED, fontSize: 12, mt: 0.5 }}>
                    Add more with <Box component="code" sx={MONO}>ATLAS_RUNNER_TOOLS=terraform,kubectl</Box> when you start the runner.
                </Typography>
            </Section>

            <Section title="Environment file">
                {caps?.env_file && (
                    <Typography sx={{ ...MONO, mb: 0.75 }} data-testid="runner-env-file">
                        {caps.env_file}
                    </Typography>
                )}
                {caps && caps.env_keys.length > 0 ? (
                    <>
                        <Stack direction="row" spacing={0.25} useFlexGap sx={{ flexWrap: 'wrap', mb: 0.5 }}>
                            {caps.env_keys.map((k) => (
                                <SspartBadge key={k} variant='outline'>{k}</SspartBadge>
                            ))}
                        </Stack>
                        <Typography sx={{ ...MUTED, fontSize: 12 }}>Values stay on this machine. Atlas only sees the names.</Typography>
                    </>
                ) : (
                    <Typography sx={MUTED}>
                        No variables yet. Add KEY=VALUE lines to{' '}
                        <Box component="code" sx={MONO}>
                            {caps?.env_file || '~/.atlas-runner/<name>/env'}
                        </Box>{' '}
                        (chmod 600), then press Re-check.
                    </Typography>
                )}
            </Section>

            <Section title="Labels">
                {editing ? (
                    <LabelsEditor r={r} onDone={() => setEditing(false)} />
                ) : r.labels.length > 0 ? (
                    <Stack direction="row" spacing={0.25} useFlexGap sx={{ flexWrap: 'wrap' }}>
                        {r.labels.map((l) => (
                            <SspartBadge key={l} variant='outline'>{l}</SspartBadge>
                        ))}
                    </Stack>
                ) : (
                    <Typography sx={MUTED}>No labels.</Typography>
                )}
            </Section>

            <Section title="Checkouts">
                {r.checkouts.length === 0 ? (
                    <Typography sx={MUTED}>No checkouts on this runner yet.</Typography>
                ) : (
                    <Box sx={{ overflowX: 'auto' }}>
                        <Table size="small" aria-label="Checkouts">
                            <TableHead>
                                <TableRow>
                                    <TableCell>Repo</TableCell>
                                    <TableCell>Project</TableCell>
                                    <TableCell>Path</TableCell>
                                    <TableCell>Status</TableCell>
                                    <TableCell>Last fetch</TableCell>
                                </TableRow>
                            </TableHead>
                            <TableBody>
                                {r.checkouts.map((c) => (
                                    <TableRow key={`${c.repo_id}-${c.path}`}>
                                        <TableCell sx={{ fontSize: 13 }}>{c.repo_name}</TableCell>
                                        <TableCell sx={{ fontSize: 13 }}>
                                            <Link component={RouterLink} to={`/projects/${c.project_id}`} underline="hover">
                                                {c.project_name}
                                            </Link>
                                        </TableCell>
                                        <TableCell sx={MONO}>{c.path}</TableCell>
                                        <TableCell>
                                            <CloneStatusChip status={c.clone_status === 'failed' ? 'error' : c.clone_status} />
                                        </TableCell>
                                        <TableCell sx={{ fontSize: 13 }}>{c.last_fetch_at ? new Date(c.last_fetch_at).toLocaleString() : '—'}</TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </Box>
                )}
            </Section>

            <Section title="Recent runs">
                {r.recent_runs.length === 0 ? (
                    <Typography sx={MUTED}>No runs on this runner yet.</Typography>
                ) : (
                    <Box sx={{ overflowX: 'auto' }}>
                        <Table size="small" aria-label="Recent runs">
                            <TableHead>
                                <TableRow>
                                    <TableCell>Task</TableCell>
                                    <TableCell>Status</TableCell>
                                    <TableCell>Started</TableCell>
                                    <TableCell />
                                </TableRow>
                            </TableHead>
                            <TableBody>
                                {r.recent_runs.map((run) => (
                                    <TableRow key={run.id}>
                                        <TableCell sx={{ fontSize: 13 }}>
                                            {run.item_id ? (
                                                <Link component={RouterLink} to={itemPath(run.item_type ?? 'task', run.item_id)} underline="hover">
                                                    {run.item_title ?? run.item_id}
                                                </Link>
                                            ) : (
                                                run.workflow_name
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            <WorkflowRunStatusChip status={run.status} />
                                        </TableCell>
                                        <TableCell sx={{ fontSize: 13 }}>{new Date(run.started_at).toLocaleString()}</TableCell>
                                        <TableCell align="right">
                                            <Link component={RouterLink} to={`/workflows/${run.workflow_id}/runs/${run.id}`} underline="hover" sx={{ fontSize: 13 }}>
                                                Open run
                                            </Link>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    </Box>
                )}
            </Section>
        </Box>
    );
}
