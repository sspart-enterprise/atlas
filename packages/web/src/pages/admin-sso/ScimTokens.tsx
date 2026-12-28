import { useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { IOrgSettings, IScimToken } from '@atlas/shared';
import { ConfirmActionModal } from '../../components/ConfirmActionModal.js';
import {
    useCreateScimToken,
    useRevokeScimToken,
    useScimTokens,
} from '../../hooks/useScimTokens.js';
import { formatAbsolute } from '../../utils/time.js';
import { CopyField } from './SamlForm.js';
import { SspartButton } from '@sspart/ui/button';

import Box from '@mui/material/Box';
import { SspartAlert } from '@sspart/ui/feedback';

function NewTokenDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const create = useCreateScimToken();
    const [label, setLabel] = useState('');
    const secret = create.data?.secret;
    const close = () => {
        // The secret leaves memory with the dialog: it is never shown again.
        create.reset();
        setLabel('');
        onClose();
    };
    return (
        <Dialog open={open} onClose={secret ? undefined : close} maxWidth="sm" fullWidth>
            <DialogTitle>New SCIM token</DialogTitle>
            <DialogContent>
                {secret ? (
                    <Stack spacing={1} sx={{ pt: 0.5 }}>
                        <CopyField label="Token" value={secret} />
                        <SspartAlert tone="warning">Copy this token into your identity provider now. You won't see it again.
                                                        To rotate, create a new token, update your identity provider, then
                                                        revoke the old one.
                                                    </SspartAlert>
                    </Stack>
                ) : (
                    <Stack
                        component="form"
                        id="scim-token-form"
                        spacing={1}
                        sx={{ pt: 0.5 }}
                        onSubmit={(e) => {
                            e.preventDefault();
                            create.mutate(label.trim());
                        }}
                    >
                        <TextField
                            label="Label"
                            required
                            autoFocus
                            value={label}
                            onChange={(e) => setLabel(e.target.value)}
                            slotProps={{ htmlInput: { maxLength: 100 } }}
                        />
                        {create.error && <SspartAlert tone="error">{create.error.message}</SspartAlert>}
                    </Stack>
                )}
            </DialogContent>
            <DialogActions>
                {secret ? (
                    <SspartButton onClick={close}>
                        Done
                    </SspartButton>
                ) : (
                    <>
                        <SspartButton tone='neutral' variant='ghost' onClick={close}>Cancel</SspartButton>
                        <SspartButton
                            type="submit"
                            form="scim-token-form"
                            disabled={!label.trim() || create.isPending}>
                            Create
                        </SspartButton>
                    </>
                )}
            </DialogActions>
        </Dialog>
    );
}

/** Admin → SSO: SCIM provisioning, under either protocol's form. */
export function ScimTokens({ org }: { org: IOrgSettings }) {
    const { data: tokens } = useScimTokens();
    const revoke = useRevokeScimToken();
    const [creating, setCreating] = useState(false);
    const [revoking, setRevoking] = useState<IScimToken | null>(null);

    return (
        <Paper variant="outlined" sx={{ p: 1.5 }}>
            <Stack spacing={1}>
                <Typography component="h2" sx={{ fontSize: 16, fontWeight: 600 }}>
                    SCIM provisioning
                </Typography>
                <Typography
                    variant='caption'
                    sx={{
                        color: 'text.secondary',
                    }}
                    component='p'>
                    Your identity provider creates, updates and deactivates people through SCIM 2.0.
                    Deactivating someone there signs them out of Atlas and revokes their runners at
                    once.
                </Typography>
                <CopyField label="SCIM base URL" value={org.scim_base_url} />
                {tokens && tokens.length > 0 && (
                    <Table size="small" aria-label="SCIM tokens">
                        <TableHead>
                            <TableRow>
                                <TableCell>Label</TableCell>
                                <TableCell>Created</TableCell>
                                <TableCell>Last used</TableCell>
                                <TableCell />
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {tokens.map((t) => (
                                <TableRow key={t.id}>
                                    <TableCell>{t.label}</TableCell>
                                    <TableCell>{formatAbsolute(t.created_at)}</TableCell>
                                    <TableCell>
                                        {t.last_used_at ? formatAbsolute(t.last_used_at) : 'Never'}
                                    </TableCell>
                                    <TableCell align="right">
                                        <SspartButton tone='error' variant='ghost' size="small" onClick={() => setRevoking(t)}>
                                            Revoke
                                        </SspartButton>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
                {revoke.error && <SspartAlert tone="error">{revoke.error.message}</SspartAlert>}
                <Box
                    sx={{
                        alignSelf: 'flex-start'
                    }}>
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        onClick={() => setCreating(true)}
                    >
                        New token
                    </SspartButton>
                </Box>
            </Stack>
            <NewTokenDialog open={creating} onClose={() => setCreating(false)} />
            <ConfirmActionModal
                open={revoking !== null}
                title="Revoke token"
                body={`Revoke ${revoking?.label ?? ''}? Your identity provider stops provisioning until it has a new token.`}
                confirmLabel="Revoke"
                tone="destructive"
                busy={revoke.isPending}
                onCancel={() => setRevoking(null)}
                onConfirm={() => {
                    if (revoking)
                        revoke.mutate(revoking.id, { onSettled: () => setRevoking(null) });
                }}
            />
        </Paper>
    );
}
