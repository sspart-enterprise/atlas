import { useMemo, useState, type FormEvent } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Autocomplete from '@mui/material/Autocomplete';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Step from '@mui/material/Step';
import StepLabel from '@mui/material/StepLabel';
import Stepper from '@mui/material/Stepper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { AtlasApiError, type SetupInput } from '../api/api.js';
import { AuthCard } from '../components/AuthCard.js';
import { LicenseKeyField } from '../components/LicenseKeyField.js';
import { useCompleteSetup } from '../hooks/useAuth.js';

const STEPS = ['Setup token', 'Admin account', 'License', 'Single sign-on', 'Organisation'];
const MIN_PASSWORD = 12;
const BROWSER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const EMPTY_SSO = { issuer: '', client_id: '', client_secret: '', domains: '', admin_group: '' };

function setupErrorCopy(error: unknown): string | null {
    if (!error) return null;
    if (error instanceof AtlasApiError && error.status === 401) {
        return 'That setup token is not valid';
    }
    if (error instanceof AtlasApiError && error.status === 409) {
        return 'Setup is already complete — sign in instead.';
    }
    return error instanceof Error ? error.message : 'Setup failed.';
}

export function Setup() {
    const navigate = useNavigate();
    const complete = useCompleteSetup();
    const zones = useMemo(() => Intl.supportedValuesOf('timeZone'), []);
    const [step, setStep] = useState(0);
    const [token, setToken] = useState('');
    const [admin, setAdmin] = useState({ email: '', display_name: '', password: '' });
    const [sso, setSso] = useState(EMPTY_SSO);
    const [useSso, setUseSso] = useState(false);
    const [license, setLicense] = useState('');
    const [orgName, setOrgName] = useState('');
    const [timezone, setTimezone] = useState(BROWSER_ZONE);

    const next = () => setStep((s) => s + 1);
    const back = () => setStep((s) => s - 1);
    const ssoComplete =
        !!sso.issuer &&
        !!sso.client_id &&
        !!sso.client_secret &&
        !!sso.domains.trim() &&
        !!sso.admin_group;
    const adminComplete =
        !!admin.email && !!admin.display_name.trim() && admin.password.length >= MIN_PASSWORD;

    const finish = () => {
        const body: SetupInput = {
            setup_token: token,
            admin,
            org_name: orgName,
            scheduling_timezone: timezone,
            ...(license.trim() ? { license: license.trim() } : {}),
            ...(useSso
                ? {
                      oidc: {
                          issuer: sso.issuer,
                          client_id: sso.client_id,
                          client_secret: sso.client_secret,
                          allowed_domains: sso.domains
                              .split(',')
                              .map((d) => d.trim())
                              .filter(Boolean),
                          admin_group: sso.admin_group,
                      },
                  }
                : {}),
        };
        complete.mutate(body, { onSuccess: () => navigate('/', { replace: true }) });
    };

    const onSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (step === 4) finish();
    };

    const errorCopy = setupErrorCopy(complete.error);
    const alreadyDone = complete.error instanceof AtlasApiError && complete.error.status === 409;

    return (
        <AuthCard title="Set up Atlas" width={560}>
            <Stepper activeStep={step} alternativeLabel sx={{ mb: 3 }}>
                {STEPS.map((label) => (
                    <Step key={label}>
                        <StepLabel>{label}</StepLabel>
                    </Step>
                ))}
            </Stepper>
            <Stack component="form" spacing={2} onSubmit={onSubmit} noValidate>
                {step === 0 && (
                    <TextField
                        label="Setup token"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        helperText="Printed in the server log the first time Atlas starts."
                        autoFocus
                        required
                    />
                )}
                {step === 1 && (
                    <>
                        <TextField
                            label="Email"
                            type="email"
                            autoComplete="username"
                            value={admin.email}
                            onChange={(e) => setAdmin({ ...admin, email: e.target.value })}
                            required
                        />
                        <TextField
                            label="Your name"
                            value={admin.display_name}
                            onChange={(e) => setAdmin({ ...admin, display_name: e.target.value })}
                            required
                        />
                        <TextField
                            label="Password"
                            type="password"
                            autoComplete="new-password"
                            value={admin.password}
                            onChange={(e) => setAdmin({ ...admin, password: e.target.value })}
                            helperText={`At least ${MIN_PASSWORD} characters. This is the break-glass account if single sign-on is down.`}
                            required
                        />
                    </>
                )}
                {step === 2 && (
                    <>
                        <Typography variant="body2" color="text.secondary">
                            Upload the license file from Sspart, or paste its key. Without a license
                            only your admin account can sign in; you can add one later in Admin →
                            License.
                        </Typography>
                        <LicenseKeyField value={license} onChange={setLicense} />
                    </>
                )}
                {step === 3 && (
                    <>
                        <Typography variant="body2" color="text.secondary">
                            Optional. Connect an OIDC identity provider so people sign in with their
                            work account.
                        </Typography>
                        <TextField
                            label="Issuer URL"
                            value={sso.issuer}
                            onChange={(e) => setSso({ ...sso, issuer: e.target.value })}
                        />
                        <TextField
                            label="Client ID"
                            value={sso.client_id}
                            onChange={(e) => setSso({ ...sso, client_id: e.target.value })}
                        />
                        <TextField
                            label="Client secret"
                            type="password"
                            value={sso.client_secret}
                            onChange={(e) => setSso({ ...sso, client_secret: e.target.value })}
                        />
                        <TextField
                            label="Allowed domains"
                            value={sso.domains}
                            onChange={(e) => setSso({ ...sso, domains: e.target.value })}
                            helperText="Comma-separated, e.g. acme.com, acme.io"
                        />
                        <TextField
                            label="Admin group"
                            value={sso.admin_group}
                            onChange={(e) => setSso({ ...sso, admin_group: e.target.value })}
                            helperText="Members of this IdP group become org admins."
                        />
                    </>
                )}
                {step === 4 && (
                    <>
                        <TextField
                            label="Organisation name"
                            value={orgName}
                            onChange={(e) => setOrgName(e.target.value)}
                            autoFocus
                            required
                        />
                        <Autocomplete
                            options={zones}
                            value={timezone}
                            onChange={(_e, v) => setTimezone(v)}
                            disableClearable
                            renderInput={(params) => (
                                <TextField
                                    {...params}
                                    label="Timezone"
                                    helperText="Schedules run on this clock."
                                />
                            )}
                        />
                    </>
                )}

                {errorCopy && (
                    <Alert
                        severity="error"
                        action={
                            alreadyDone ? (
                                <Button
                                    component={RouterLink}
                                    to="/login"
                                    color="inherit"
                                    size="small"
                                >
                                    Sign in
                                </Button>
                            ) : undefined
                        }
                    >
                        {errorCopy}
                    </Alert>
                )}

                <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
                    {step > 0 && <Button onClick={back}>Back</Button>}
                    {step === 2 && (
                        <Button
                            onClick={() => {
                                setLicense('');
                                next();
                            }}
                        >
                            Skip
                        </Button>
                    )}
                    {step === 3 && (
                        <Button
                            onClick={() => {
                                setUseSso(false);
                                next();
                            }}
                        >
                            Skip
                        </Button>
                    )}
                    {step === 0 && (
                        <Button variant="contained" onClick={next} disabled={!token.trim()}>
                            Next
                        </Button>
                    )}
                    {step === 1 && (
                        <Button variant="contained" onClick={next} disabled={!adminComplete}>
                            Next
                        </Button>
                    )}
                    {step === 2 && (
                        <Button variant="contained" onClick={next} disabled={!license.trim()}>
                            Next
                        </Button>
                    )}
                    {step === 3 && (
                        <Button
                            variant="contained"
                            onClick={() => {
                                setUseSso(true);
                                next();
                            }}
                            disabled={!ssoComplete}
                        >
                            Next
                        </Button>
                    )}
                    {step === 4 && (
                        <Button
                            type="submit"
                            variant="contained"
                            disabled={!orgName.trim() || complete.isPending}
                        >
                            Finish setup
                        </Button>
                    )}
                </Stack>
            </Stack>
        </AuthCard>
    );
}
