import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useApproveRunner, useRunnerConnectRequest } from '../hooks/useRunners.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../theme/tokens.js';

/** `/runners/connect` — approve the code `atlas-runner configure` printed (spec §7.2). */
export function RunnerConnect() {
    useSetPageTitle('Connect runner');
    const [params] = useSearchParams();
    const navigate = useNavigate();
    const me = useCurrentUser();
    const [code, setCode] = useState(params.get('code') ?? '');
    const request = useRunnerConnectRequest(code);
    const approve = useApproveRunner();
    const [denied, setDenied] = useState(false);

    const decide = (yes: boolean) =>
        approve.mutate(
            { code, approve: yes },
            { onSuccess: () => (yes ? navigate('/runners') : setDenied(true)) },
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
                                {request.data.hostname ? ` on ${request.data.hostname}` : ''} to {me?.display_name ?? 'your account'}?
                            </Typography>
                            <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60 }}>
                                It will run the Tasks you own with this machine’s git, GitHub and AI logins. Only approve a code you just saw in
                                your own terminal.
                            </Typography>
                            <Typography sx={{ fontSize: 12, fontFamily: TYPOGRAPHY.fontFamilyMono, color: ATLAS_PALETTE.slate60 }}>
                                {request.data.user_code} · {request.data.os ?? 'unknown OS'}
                            </Typography>
                            {approve.error && <Alert severity="error">{approve.error.message}</Alert>}
                            <Stack direction="row" spacing={1}>
                                <Button variant="contained" disabled={approve.isPending} onClick={() => decide(true)}>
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
