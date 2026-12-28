import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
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
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { RUNNER_LABELS_HELP, RUNNER_LABELS_RULE, parseRunnerLabels, runnerLabelsValid } from '../utils/runnerLabels.js';
import { SspartIcon } from '@sspart/ui/icon';

import { iconFor } from '../theme/icons.js';
import { SspartButton } from '@sspart/ui/button';

/** Mounted only once an org admin ticks Shared runner: approving rotates a shared runner of the same name. */
function ReplacesShared({ name }: { name: string }) {
    const { data: runners = [] } = useRunners('all');
    if (!runners.some((r) => r.user_id === null && r.name === name)) return null;
    return <Alert severity="warning">This replaces existing shared runner {name}: its old process is disconnected.</Alert>;
}

const OS_LABELS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

function Glyph({ name, size = 18, color = COLOR.text.secondary }: { name: string; size?: number; color?: string }) {
    return (
        <SspartIcon
            name={iconFor(name)}
            size={size}
            style={{
                color: color
            }} />
    );
}

function StepTitle({ n, title, done }: { n: number; title: string; done?: boolean }) {
    return (
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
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
                    color: done ? COLOR.brand.onFill : COLOR.text.primary,
                    bgcolor: done ? COLOR.brand.fill : COLOR.neutral.bg,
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
        <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', minWidth: 0 }}>
            <Glyph name={icon} />
            <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, width: 72, flexShrink: 0 }}>{label}</Typography>
            <Typography
                sx={{
                    fontSize: 13,
                    color: COLOR.text.primary,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    ...(mono ? { fontFamily: font.mono } : {}),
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
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader icon="dns" title="Connect runner" subtitle="Approve a runner you are configuring on your machine." />
            <Box sx={{ maxWidth: 560, mx: 'auto' }}>
                <Paper
                    variant="outlined"
                    sx={{ p: { xs: 2, sm: 2.5 }, borderRadius: '12px', borderColor: COLOR.border.base }}
                >
                    <Stack spacing={1.5}>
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
                                    fontFamily: font.mono,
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
                                <Typography sx={{ fontSize: 14, color: COLOR.text.primary }}>
                                    Connect runner <Box component="strong">“{found.name}”</Box>
                                    {found.hostname ? ` on ${found.hostname}` : ''}
                                    {shared ? ' as a shared runner?' : ` to ${me?.display_name ?? 'your account'}?`}
                                </Typography>
                                <Stack spacing={0.625} sx={{ p: 1.25, borderRadius: '10px', bgcolor: COLOR.neutral.bg }}>
                                    <Fact icon="dns" label="Runner" value={found.name} />
                                    <Fact icon="terminal" label="Machine" value={found.hostname ?? 'unknown'} mono={!!found.hostname} />
                                    <Fact icon="memory" label="System" value={found.os ? (OS_LABELS[found.os] ?? found.os) : 'unknown OS'} />
                                    <Fact icon="key" label="Code" value={found.user_code} mono />
                                </Stack>
                                <Stack direction="row" spacing={0.75} sx={{ alignItems: 'flex-start' }}>
                                    <Glyph name="shield" color={COLOR.warning.fg} />
                                    <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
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
                                <Stack direction="row" spacing={0.75} sx={{ justifyContent: 'flex-end' }}>
                                    <SspartButton tone='neutral' variant='outline' disabled={approve.isPending} onClick={() => decide(false)}>
                                        Deny
                                    </SspartButton>
                                    <SspartButton disabled={approve.isPending || labelsBad} onClick={() => decide(true)}>
                                        Connect runner
                                    </SspartButton>
                                </Stack>
                            </>
                        )}
                    </Stack>
                </Paper>

                {!found && (
                    <Stack component="ol" spacing={1} sx={{ listStyle: 'none', p: 0, mt: 2, mb: 0 }}>
                        {HOW_IT_WORKS.map(([icon, text]) => (
                            <Stack component="li" key={icon} direction="row" spacing={0.75} sx={{ alignItems: 'center' }}>
                                <Glyph name={icon} />
                                <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>{text}</Typography>
                            </Stack>
                        ))}
                    </Stack>
                )}
            </Box>
        </Box>
    );
}
