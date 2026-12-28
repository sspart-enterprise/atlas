import { useState } from 'react';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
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

import { SspartDialog } from '@sspart/ui/overlays';

import { SspartTextField } from '@sspart/ui/inputs';
import { SspartSimpleTable } from '@sspart/ui/simple-table';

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
        <SspartDialog
            open={open}
            onClose={close}
            persistent={Boolean(secret)}
            title='New SCIM token'
            actions={secret ? (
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
            )}>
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
                    <SspartTextField
                        label="Label"
                        required
                        autoFocus
                        value={label}
                        onChange={setLabel}
                        maxLength={100} />
                    {create.error && <SspartAlert tone="error">{create.error.message}</SspartAlert>}
                </Stack>
            )}
        </SspartDialog>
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
                    <SspartSimpleTable
                        label="SCIM tokens"
                        rows={tokens}
                        columns={[
                            { field: 'label', header: 'Label' },
                            { field: 'created_at', header: 'Created', render: (t) => formatAbsolute(t.created_at) },
                            {
                                field: 'last_used_at',
                                header: 'Last used',
                                render: (t) => (t.last_used_at ? formatAbsolute(t.last_used_at) : 'Never'),
                            },
                        ]}
                        rowActions={(t) => [
                            { label: 'Revoke', icon: 'trash', destructive: true, onClick: () => setRevoking(t) },
                        ]}
                    />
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
