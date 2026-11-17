import { useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import type { IOrgSettings } from '@atlas/shared';
import type { UpdateOrgSettingsInput } from '../api/api.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useSettings, useUpdateOrgSettings } from '../hooks/useSettings.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';

function OrgForm({ org }: { org: IOrgSettings }) {
    const save = useUpdateOrgSettings();
    const [name, setName] = useState(org.org_name);
    const [timezone, setTimezone] = useState(org.scheduling_timezone);
    // V8's canonical list omits zones like `UTC` and `Asia/Kolkata` that the
    // API accepts, so the saved zone is always offered.
    const zones = useMemo(() => {
        const all = Intl.supportedValuesOf('timeZone');
        return all.includes(org.scheduling_timezone) ? all : [org.scheduling_timezone, ...all];
    }, [org.scheduling_timezone]);

    const patch: UpdateOrgSettingsInput = {
        ...(name.trim() !== org.org_name ? { org_name: name.trim() } : {}),
        ...(timezone !== org.scheduling_timezone ? { scheduling_timezone: timezone } : {}),
    };
    const dirty = Object.keys(patch).length > 0;

    return (
        <Stack
            component="form"
            spacing={3}
            onSubmit={(e) => {
                e.preventDefault();
                save.mutate(patch);
            }}
        >
            <TextField
                label="Organisation name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                slotProps={{ htmlInput: { maxLength: 200 } }}
                helperText="Shown on the sign-in page and in Preferences."
            />
            <Autocomplete
                options={zones}
                value={timezone}
                onChange={(_e, v) => setTimezone(v)}
                disableClearable
                renderInput={(params) => (
                    <TextField
                        {...params}
                        label="Scheduling timezone"
                        helperText="Scheduled workflows fire on this clock. Changing it re-times every schedule."
                    />
                )}
            />
            {save.error && <Alert severity="error">{save.error.message}</Alert>}
            {save.isSuccess && !dirty && <Alert severity="success">Org settings saved.</Alert>}
            <Button
                type="submit"
                variant="contained"
                sx={{ alignSelf: 'flex-start' }}
                disabled={!dirty || !name.trim() || save.isPending}
            >
                Save
            </Button>
        </Stack>
    );
}

/** Admin → Org settings: the org name and the clock schedules run on. */
export function AdminOrg() {
    useSetPageTitle('Org settings');
    const user = useCurrentUser();
    const { data } = useSettings();

    if (user && user.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="enterprise"
                title="Org settings"
                subtitle="Organisation-wide values. Changes are audited."
            />
            {!user || !data ? (
                <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                    <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />
                </Box>
            ) : (
                <SettingsSection>
                    <OrgForm org={data} />
                </SettingsSection>
            )}
        </Box>
    );
}
