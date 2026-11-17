import { useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { ILicenseDetail, ILicenseStatus, LicenseState } from '@atlas/shared';
import { api } from '../api/api.js';
import { LicenseKeyField } from '../components/LicenseKeyField.js';
import { licenseDate } from '../components/LicenseBanner.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useLicenseStatus, useUploadLicense } from '../hooks/useLicense.js';
import { ATLAS_PALETTE, TYPOGRAPHY } from '../theme/tokens.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';

const STATE_COPY: Record<LicenseState, string> = {
    unlicensed: 'No license installed',
    invalid: 'License not valid',
    valid: 'Active',
    expiring: 'Expiring soon',
    grace: 'Expired, in grace period',
    read_only: 'Expired: read-only',
};

function Row({
    label,
    value,
    mono = false,
}: {
    label: string;
    value: string | number;
    mono?: boolean;
}) {
    return (
        <Box
            sx={{
                display: 'flex',
                gap: 2,
                py: 1,
                borderBottom: `1px solid ${ATLAS_PALETTE.slate10}`,
            }}
        >
            <Typography
                sx={{ width: 180, flexShrink: 0, fontSize: 13, color: ATLAS_PALETTE.slate60 }}
            >
                {label}
            </Typography>
            <Typography
                sx={{
                    fontSize: 13,
                    color: ATLAS_PALETTE.slate,
                    wordBreak: 'break-all',
                    ...(mono ? { fontFamily: TYPOGRAPHY.fontFamilyMono } : {}),
                }}
            >
                {value}
            </Typography>
        </Box>
    );
}

function StateAlert({ d }: { d: ILicenseDetail }) {
    if (d.state === 'unlicensed') {
        return (
            <Alert severity="info">
                No license installed. People who already have an account keep signing in; nobody new
                can join until a license is uploaded.
            </Alert>
        );
    }
    if (d.state === 'invalid') {
        return (
            <Alert severity="error">
                The stored license is not valid ({d.error}). Only existing accounts can sign in
                until a new license is uploaded.
            </Alert>
        );
    }
    return null;
}

function Details({ s, d }: { s: ILicenseStatus; d: ILicenseDetail }) {
    const known = d.license_id !== null;
    return (
        <Box>
            <Row label="Status" value={STATE_COPY[d.state]} />
            <Row label="Seats used" value={`${d.seats_used} of ${d.seats}`} mono />
            {known && (
                <>
                    <Row label="Customer" value={d.customer_name ?? ''} />
                    <Row label="Tier" value={d.tier ?? ''} />
                    <Row label="Mode" value={d.mode === 'offline' ? 'Offline' : 'Online'} />
                    <Row label="Issued" value={licenseDate(d.issued_at)} mono />
                    <Row label="Expires" value={licenseDate(s.expires_at)} mono />
                    <Row label="Read-only from" value={licenseDate(s.grace_ends_at)} mono />
                    <Row label="License ID" value={d.license_id ?? ''} mono />
                </>
            )}
            <Row label="Install ID" value={d.install_id ?? ''} mono />
            {d.mode === 'online' && (
                <Row
                    label="Last check-in"
                    value={
                        d.last_check_in_error
                            ? `Failed: ${d.last_check_in_error}`
                            : d.last_check_in_at
                              ? licenseDate(d.last_check_in_at)
                              : 'Not yet'
                    }
                />
            )}
        </Box>
    );
}

/** Admin → License: status, seats, expiry, upload, usage-report export. */
export function AdminLicense() {
    useSetPageTitle('License');
    const user = useCurrentUser();
    const { data, isLoading } = useLicenseStatus();
    const upload = useUploadLicense();
    const [key, setKey] = useState('');

    if (user && user.org_role !== 'admin') return <NotFound />;
    if (!user || isLoading || !data?.detail) {
        return (
            <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.green }} />
            </Box>
        );
    }
    const d = data.detail;

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="key"
                title="License"
                subtitle="Seats and expiry for this Atlas install."
                actions={
                    <Button
                        variant="outlined"
                        component="a"
                        href={api.license.usageReportUrl()}
                        download
                    >
                        Export usage report
                    </Button>
                }
            />
            <SettingsSection>
                <Stack spacing={3}>
                    <StateAlert d={d} />
                    <Details s={data} d={d} />
                    <Stack spacing={2}>
                        <Typography variant="h6">
                            {d.license_id ? 'Replace license' : 'Upload license'}
                        </Typography>
                        <LicenseKeyField value={key} onChange={setKey} />
                        {upload.error && <Alert severity="error">{upload.error.message}</Alert>}
                        {upload.isSuccess && !upload.isPending && (
                            <Alert severity="success">License installed.</Alert>
                        )}
                        <Button
                            variant="contained"
                            sx={{ alignSelf: 'flex-start' }}
                            disabled={!key.trim() || upload.isPending}
                            onClick={() =>
                                upload.mutate(key.trim(), { onSuccess: () => setKey('') })
                            }
                        >
                            Install license
                        </Button>
                    </Stack>
                </Stack>
            </SettingsSection>
        </Box>
    );
}
