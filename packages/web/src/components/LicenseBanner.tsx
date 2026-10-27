import { Link as RouterLink } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import type { ILicenseStatus } from '@atlas/shared';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useLicenseStatus } from '../hooks/useLicense.js';

export function licenseDate(iso: string | null): string {
    return iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
}

function copy(status: ILicenseStatus): string {
    switch (status.banner) {
        case 'expiring':
            return `Your Atlas license expires on ${licenseDate(status.expires_at)}.`;
        case 'grace':
            return `Your Atlas license expired on ${licenseDate(status.expires_at)}. Atlas becomes read-only on ${licenseDate(status.grace_ends_at)}.`;
        default:
            return 'License expired: read-only. New workflow runs and terminal sessions are off until a new license is uploaded; everything stays readable.';
    }
}

/** Spec §4.2 / §9: expiry (admins), grace and read-only (everyone) banners. */
export function LicenseBanner() {
    const { data } = useLicenseStatus();
    const isAdmin = useCurrentUser()?.org_role === 'admin';
    if (!data?.banner) return null;
    return (
        <Alert
            severity={data.banner === 'expiring' ? 'warning' : 'error'}
            square
            action={
                isAdmin ? (
                    <Button component={RouterLink} to="/admin/license" color="inherit" size="small">
                        Upload license
                    </Button>
                ) : undefined
            }
        >
            {copy(data)}
            {!isAdmin && ' Contact your Atlas admin.'}
        </Alert>
    );
}
