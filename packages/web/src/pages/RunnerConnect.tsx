import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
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

    const decide = (yes: boolean) =>
        approve.mutate(
            { code, approve: yes, shared: yes && shared ? { labels } : undefined },
            { onSuccess: () => (yes ? navigate(shared ? '/admin/runners' : '/runners') : setDenied(true)) },
        );

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4, maxWidth: 720 }}>
            <PageHeader icon="dns" title="Connect runner" subtitle="Approve a runner you are configuring on your machine." />
            <Paper variant="outlined" sx={{ p: 3 }}>
                <Stack spacing={2}>
                    <TextField
                        label="Code"
                        value={code}
                        onChange={(e) => setCode(e.target.value.toUpperCase())}
                        placeholder="KQ7M-2XPD"
                        sx={{ '& input': { fontFamily: TYPOGRAPHY.fontFamilyMono } }}
                    />
                    {request.error && <Alert severity="error">{request.error.message}</Alert>}
                    {denied && <Alert severity="info">Denied. The runner will not connect.</Alert>}
                    {request.data && !denied && (
                        <>
                            <Typography sx={{ fontSize: 15 }}>
                                Connect runner <Box component="strong">“{request.data.name}”</Box>
                                {request.data.hostname ? ` on ${request.data.hostname}` : ''}
                                {shared ? ' as a shared runner?' : ` to ${me?.display_name ?? 'your account'}?`}
                            </Typography>
                            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                                {shared
                                    ? 'It will run Tasks from every project that allows shared runners, with this machine’s git, GitHub and AI logins. Pull requests it opens are authored by the account logged in there. Only approve a code you just saw in that machine’s log.'
                                    : 'It will run the Tasks you own with this machine’s git, GitHub and AI logins. Only approve a code you just saw in your own terminal.'}
                            </Typography>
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
                            {shared && <ReplacesShared name={request.data.name} />}
                            <Typography sx={{ fontSize: 12, fontFamily: TYPOGRAPHY.fontFamilyMono, color: ATLAS_PALETTE.slate60 }}>
                                {request.data.user_code} · {request.data.os ?? 'unknown OS'}
                            </Typography>
                            {approve.error && <Alert severity="error">{approve.error.message}</Alert>}
                            <Stack direction="row" spacing={1}>
                                <Button variant="contained" disabled={approve.isPending || labelsBad} onClick={() => decide(true)}>
                                    Connect
                                </Button>
                                <Button disabled={approve.isPending} onClick={() => decide(false)}>
                                    Deny
                                </Button>
                            </Stack>
                        </>
                    )}
                </Stack>
            </Paper>
        </Box>
    );
}
