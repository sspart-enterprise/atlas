import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import CircularProgress from '@mui/material/CircularProgress';
import Divider from '@mui/material/Divider';
import InputAdornment from '@mui/material/InputAdornment';
import FormControlLabel from '@mui/material/FormControlLabel';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { FormHeading } from '../components/FormHeading.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useApproveRunner, useRunnerConnectRequest, useRunners } from '../hooks/useRunners.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../theme/tokens.js';
import { RUNNER_LABELS_HELP, RUNNER_LABELS_RULE, parseRunnerLabels, runnerLabelsValid } from '../utils/runnerLabels.js';

/** Mounted only once an org admin ticks Shared runner: approving rotates a shared runner of the same name. */
function ReplacesShared({ name }: { name: string }) {
    const { data: runners = [] } = useRunners('all');
    if (!runners.some((r) => r.user_id === null && r.name === name)) return null;
    return <Alert severity="warning">This replaces existing shared runner {name}: its old process is disconnected.</Alert>;
}

const OS_LABELS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

function Glyph({ name, size = 18, color = ATLAS_PALETTE.slate60 }: { name: string; size?: number; color?: string }) {
    return (
        <Box component="span" className="material-symbols-rounded" aria-hidden="true" sx={{ fontSize: size, lineHeight: 1, color, flexShrink: 0 }}>
            {name}
        </Box>
    );
}

function StepTitle({ n, title, done }: { n: number; title: string; done?: boolean }) {
    return (
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
            <Box
                sx={{
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 12,
                    fontWeight: 600,
                    color: done ? ATLAS_PALETTE.onAccent : ATLAS_PALETTE.slate,
                    bgcolor: done ? ATLAS_PALETTE.green : ATLAS_PALETTE.slate08,
                }}
            >
                {done ? <Glyph name="check" size={16} color="inherit" /> : n}
            </Box>
            <FormHeading>{title}</FormHeading>
        </Stack>
    );
}

function Fact({ icon, label, value, mono = false }: { icon: string; label: string; value: string; mono?: boolean }) {
    return (
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', minWidth: 0 }}>
            <Glyph name={icon} />
            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, width: 72, flexShrink: 0 }}>{label}</Typography>
            <Typography
                sx={{
                    fontSize: 13,
                    color: ATLAS_PALETTE.slate,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    ...(mono ? { fontFamily: TYPOGRAPHY.fontFamilyMono } : {}),
                }}
            >
                {value}
            </Typography>
        </Stack>
    );
}

const HOW_IT_WORKS = [
    ['terminal', 'On the machine, run atlas-runner configure. It prints a code.'],
    ['key', 'Enter that code here, check the machine, and connect it.'],
    ['dns', 'Start it with atlas-runner run. It shows Online on My runners.'],
] as const;

/** `/runners/connect` — approve the code `atlas-runner configure` printed. */
export function RunnerConnect() {
    useSetPageTitle('Connect runner');
    const [params] = useSearchParams();
    const navigate = useNavigate();
    const me = useCurrentUser();
    const [code, setCode] = useState(params.get('code') ?? '');
    const request = useRunnerConnectRequest(code);
    const approve = useApproveRunner();
    const [denied, setDenied] = useState(false);
    const [shared, setShared] = useState(false);
    const [labelsText, setLabelsText] = useState('');
    const labels = parseRunnerLabels(labelsText);
    const labelsBad = shared && !runnerLabelsValid(labels);
    const found = request.data && !denied ? request.data : null;

    const decide = (yes: boolean) =>
        approve.mutate(
            { code, approve: yes, shared: yes && shared ? { labels } : undefined },
            { onSuccess: () => (yes ? navigate(shared ? '/admin/runners' : '/runners') : setDenied(true)) },
        );

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader icon="dns" title="Connect runner" subtitle="Approve a runner you are configuring on your machine." />
            <Box sx={{ maxWidth: 560, mx: 'auto' }}>
                <Paper
                    variant="outlined"
                    sx={{ p: { xs: 4, sm: 5 }, borderRadius: '12px', borderColor: ATLAS_PALETTE.slate10 }}
                >
                    <Stack spacing={3}>
                        <StepTitle n={1} title="Enter the code from your terminal" done={!!found} />
                        <TextField
                            label="Code"
                            value={code}
                            onChange={(e) => setCode(e.target.value.toUpperCase())}
                            placeholder="KQ7M-2XPD"
                            autoFocus={!code}
                            autoComplete="off"
                            slotProps={{
                                htmlInput: { maxLength: 9, spellCheck: false },
                                input: {
                                    endAdornment: request.isFetching ? (
                                        <InputAdornment position="end">
                                            <CircularProgress size={18} aria-label="Looking up the code" />
                                        </InputAdornment>
                                    ) : undefined,
                                },
                            }}
                            helperText="atlas-runner configure prints it next to this page's link."
                            sx={{
                                '& input': {
                                    fontFamily: TYPOGRAPHY.fontFamilyMono,
                                    fontSize: 16,
                                    letterSpacing: '0.12em',
                                    textAlign: 'center',
                                },
                            }}
                        />
                        {request.error && <Alert severity="error">{request.error.message}</Alert>}
                        {denied && <Alert severity="info">Denied. The runner will not connect.</Alert>}

                        {found && (
                            <>
                                <Divider />
                                <StepTitle n={2} title="Check the machine and connect it" />
                                <Typography sx={{ fontSize: 14, color: ATLAS_PALETTE.slate }}>
                                    Connect runner <Box component="strong">“{found.name}”</Box>
                                    {found.hostname ? ` on ${found.hostname}` : ''}
                                    {shared ? ' as a shared runner?' : ` to ${me?.display_name ?? 'your account'}?`}
                                </Typography>
                                <Stack spacing={1.25} sx={{ p: 2.5, borderRadius: '10px', bgcolor: ATLAS_PALETTE.slate08 }}>
                                    <Fact icon="dns" label="Runner" value={found.name} />
                                    <Fact icon="terminal" label="Machine" value={found.hostname ?? 'unknown'} mono={!!found.hostname} />
                                    <Fact icon="memory" label="System" value={found.os ? (OS_LABELS[found.os] ?? found.os) : 'unknown OS'} />
                                    <Fact icon="key" label="Code" value={found.user_code} mono />
                                </Stack>
                                <Stack direction="row" spacing={1.5} sx={{ alignItems: 'flex-start' }}>
                                    <Glyph name="shield" color={ATLAS_PALETTE.warning} />
                                    <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                                        {shared
                                            ? 'It will run Tasks from every project that allows shared runners, with this machine’s git, GitHub and AI logins. Pull requests it opens are authored by the account logged in there. Only approve a code you just saw in that machine’s log.'
                                            : 'It will run the Tasks you own with this machine’s git, GitHub and AI logins. Only approve a code you just saw in your own terminal.'}
                                    </Typography>
                                </Stack>
                                {me?.org_role === 'admin' && (
                                    <FormControlLabel
                                        control={<Checkbox checked={shared} onChange={(e) => setShared(e.target.checked)} />}
                                        label="Shared runner: no owner, runs Tasks for projects that allow shared runners"
                                        slotProps={{ typography: { sx: { fontSize: 13 } } }}
                                    />
                                )}
                                {shared && (
                                    <TextField
                                        label="Labels"
                                        size="small"
                                        value={labelsText}
                                        onChange={(e) => setLabelsText(e.target.value)}
                                        error={labelsBad}
                                        helperText={labelsBad ? RUNNER_LABELS_RULE : RUNNER_LABELS_HELP}
                                    />
                                )}
                                {shared && <ReplacesShared name={found.name} />}
                                {approve.error && <Alert severity="error">{approve.error.message}</Alert>}
                                <Stack direction="row" spacing={1.5} sx={{ justifyContent: 'flex-end' }}>
                                    <Button variant="outlined" color="inherit" disabled={approve.isPending} onClick={() => decide(false)}>
                                        Deny
                                    </Button>
                                    <Button variant="contained" disabled={approve.isPending || labelsBad} onClick={() => decide(true)}>
                                        Connect runner
                                    </Button>
                                </Stack>
                            </>
                        )}
                    </Stack>
                </Paper>

                {!found && (
                    <Stack component="ol" spacing={2} sx={{ listStyle: 'none', p: 0, mt: 4, mb: 0 }}>
                        {HOW_IT_WORKS.map(([icon, text]) => (
                            <Stack component="li" key={icon} direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
                                <Glyph name={icon} />
                                <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>{text}</Typography>
                            </Stack>
                        ))}
                    </Stack>
                )}
            </Box>
        </Box>
    );
}
