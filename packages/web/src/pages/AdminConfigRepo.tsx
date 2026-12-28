import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { IConfigRepo } from '@atlas/shared';
import { ConfirmActionModal } from '../components/ConfirmActionModal.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useCredentials } from '../hooks/useCredentials.js';
import {
    useBackupConfigRepo,
    useConfigRepo,
    useRestoreConfigRepo,
    useUpdateConfigRepo,
} from '../hooks/useSettings.js';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';

function ConfigRepoForm({ saved }: { saved: IConfigRepo }) {
    const toast = useToast();
    const { data: credentials = [] } = useCredentials();
    const save = useUpdateConfigRepo();
    const backup = useBackupConfigRepo();
    const restore = useRestoreConfigRepo();
    const [url, setUrl] = useState(saved.repo_url ?? '');
    const [credentialId, setCredentialId] = useState(saved.credential_id ?? '');
    const [branch, setBranch] = useState(saved.branch);
    const [every, setEvery] = useState(String(saved.interval_minutes));
    const [confirming, setConfirming] = useState(false);

    const minutes = Number(every);
    const intervalOk = Number.isInteger(minutes) && minutes >= 5;
    const valid = branch.trim() !== '' && intervalOk && (url.trim() === '' || credentialId !== '');
    const dirty =
        url.trim() !== (saved.repo_url ?? '') ||
        credentialId !== (saved.credential_id ?? '') ||
        branch.trim() !== saved.branch ||
        minutes !== saved.interval_minutes;
    const configured = !!saved.repo_url;

    return (
        <Stack
            component="form"
            spacing={1.5}
            onSubmit={(e) => {
                e.preventDefault();
                save.mutate(
                    {
                        repo_url: url.trim() || null,
                        credential_id: credentialId || null,
                        branch: branch.trim(),
                        interval_minutes: minutes,
                    },
                    { onSuccess: () => toast.show({ message: 'Config repo saved' }) }
                );
            }}
        >
            <TextField
                label="Repository URL"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://github.com/acme/atlas-config.git"
                helperText="A private repo only this server pushes to. Leave empty to turn backups off."
            />
            <TextField
                select
                label="Service credential"
                // Empty until the list has it: while it loads, or if that credential was deleted.
                value={credentials.some((c) => c.id === credentialId) ? credentialId : ''}
                onChange={(e) => setCredentialId(e.target.value)}
                helperText="Needs write access to the repo. Add one under Service credentials."
            >
                {credentials.map((c) => (
                    <MenuItem key={c.id} value={c.id}>
                        {c.label}
                    </MenuItem>
                ))}
            </TextField>
            <TextField
                label="Branch"
                required
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
            />
            <TextField
                label="Back up every (minutes)"
                required
                type="number"
                value={every}
                onChange={(e) => setEvery(e.target.value)}
                error={!intervalOk}
                helperText="A backup is only committed when the configuration changed. At least 5."
            />
            {save.error && <Alert severity="error">{save.error.message}</Alert>}
            {configured && saved.last_sync_at && (
                <Alert severity={saved.last_ok ? 'success' : 'error'}>
                    {saved.last_message} · {new Date(saved.last_sync_at).toLocaleString()}
                </Alert>
            )}
            <Stack
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}
            >
                <Button
                    type="submit"
                    variant="contained"
                    disabled={!dirty || !valid || save.isPending}
                >
                    Save
                </Button>
                {configured && (
                    <>
                        <Button
                            variant="outlined"
                            disabled={dirty || backup.isPending}
                            onClick={() =>
                                backup.mutate(undefined, {
                                    onSuccess: (s) =>
                                        toast.show({ message: s.last_message ?? 'Backed up' }),
                                    onError: (err) =>
                                        toast.show({ message: `Backup failed: ${err.message}` }),
                                })
                            }
                        >
                            {backup.isPending ? 'Backing up…' : 'Back up now'}
                        </Button>
                        <Button
                            variant="outlined"
                            disabled={dirty}
                            onClick={() => setConfirming(true)}
                        >
                            Restore from repo
                        </Button>
                        {dirty && (
                            <Typography
                                variant='caption'
                                sx={{
                                    color: 'text.secondary',
                                }}
                                component='p'>
                                Save first to use these settings.
                            </Typography>
                        )}
                    </>
                )}
            </Stack>
            <ConfirmActionModal
                open={confirming}
                title="Restore configuration?"
                body={
                    'The backup is written over this server’s projects, workflows, agents, users, credentials and settings. Anything here that is not in the backup is kept.\n\n' +
                    'This server must run with the old server’s ATLAS_MASTER_KEY. If your account was created on this server with an email that is also in the backup, it is replaced: sign in again with the account from the backup.'
                }
                confirmLabel="Restore"
                tone="destructive"
                busy={restore.isPending}
                onCancel={() => setConfirming(false)}
                onConfirm={() =>
                    restore.mutate(undefined, {
                        onSuccess: (r) => toast.show({ message: r.message }),
                        onError: (err) => toast.show({ message: `Restore failed: ${err.message}` }),
                        onSettled: () => setConfirming(false),
                    })
                }
            />
        </Stack>
    );
}

/** Admin → Config repo: back the server's configuration up to git, and restore it on a new server. */
export function AdminConfigRepo() {
    useSetPageTitle('Config repo');
    const user = useCurrentUser();
    const { data } = useConfigRepo();

    if (user && user.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="sync"
                title="Config repo"
                subtitle="Atlas commits its configuration to this git repo, with secrets still encrypted. To move to a new server, start it with the same ATLAS_MASTER_KEY, point it at this repo and restore."
            />
            {!user || !data ? (
                <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                    <CircularProgress size={32} sx={{ color: COLOR.brand.fg }} />
                </Box>
            ) : (
                <SettingsSection>
                    <ConfigRepoForm saved={data} />
                </SettingsSection>
            )}
        </Box>
    );
}
