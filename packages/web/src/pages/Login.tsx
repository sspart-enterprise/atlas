import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import { AtlasApiError } from '../api/api.js';
import { AuthCard } from '../components/AuthCard.js';
import { useAuthConfig, useLogin, useSetupStatus } from '../hooks/useAuth.js';

const ERROR_COPY: Record<string, string> = {
    domain_not_allowed: "Your email domain isn't allowed to sign in to this Atlas.",
    deactivated: 'Your account is deactivated. Contact your Atlas admin.',
    no_seat: 'No seat available, contact your Atlas admin.',
    sso_failed: 'Single sign-on failed. Try again or contact your Atlas admin.',
    oidc_failed: 'Single sign-on failed. Try again or contact your Atlas admin.',
};

export function Login() {
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const { data: setup } = useSetupStatus();
    const { data: config } = useAuthConfig();
    const login = useLogin();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');

    if (setup?.needs_setup) return <Navigate to="/setup" replace />;

    const sso = !!(config?.oidc_enabled || config?.saml_enabled);
    const urlError = ERROR_COPY[params.get('error') ?? ''];
    const loginError =
        login.error instanceof AtlasApiError && login.error.status === 401
            ? 'Invalid email or password'
            : login.error?.message;

    const submit = (e: FormEvent) => {
        e.preventDefault();
        login.mutate({ email, password }, { onSuccess: () => navigate('/', { replace: true }) });
    };

    return (
        <AuthCard title={config ? `Sign in to ${config.org_name}` : 'Sign in'}>
            <Stack spacing={2}>
                {urlError && <Alert severity="error">{urlError}</Alert>}
                {loginError && <Alert severity="error">{loginError}</Alert>}
                {sso && (
                    <Button variant="contained" href={config?.saml_enabled ? '/api/auth/saml/start' : '/api/auth/oidc/start'} size="large">
                        Sign in with SSO
                    </Button>
                )}
                {sso && config?.local_login_enabled && <Divider>or</Divider>}
                {config?.local_login_enabled && (
                    <Stack component="form" spacing={2} onSubmit={submit} noValidate>
                        <TextField
                            label="Email"
                            type="email"
                            autoComplete="username"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            required
                            autoFocus
                        />
                        <TextField
                            label="Password"
                            type="password"
                            autoComplete="current-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            required
                        />
                        <Button
                            type="submit"
                            variant={sso ? 'outlined' : 'contained'}
                            size="large"
                            disabled={login.isPending || !email || !password}
                        >
                            Sign in
                        </Button>
                    </Stack>
                )}
            </Stack>
        </AuthCard>
    );
}
