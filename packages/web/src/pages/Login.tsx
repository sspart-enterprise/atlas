import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import Divider from '@mui/material/Divider';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import { AtlasApiError } from '../api/api.js';
import { AuthCard } from '../components/AuthCard.js';
import { useAuthConfig, useLogin, useSetupStatus } from '../hooks/useAuth.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

const ERROR_COPY: Record<string, string> = {
    domain_not_allowed: "Your email domain isn't allowed to sign in to this Atlas. Ask your Atlas admin to add it under Admin → SSO → Allowed domains.",
    deactivated: 'Your account is deactivated. Contact your Atlas admin.',
    sso_failed: 'Single sign-on failed. Try again. If it keeps failing, your Atlas admin can sign in with the break-glass account and check Admin → SSO; the server log line starting [oidc] or [saml] has the reason.',
    oidc_failed: 'Single sign-on failed. Try again. If it keeps failing, your Atlas admin can sign in with the break-glass account and check Admin → SSO; the server log line starting [oidc] or [saml] has the reason.',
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
            <Stack spacing={1}>
                {urlError && <SspartAlert tone="error">{urlError}</SspartAlert>}
                {loginError && <SspartAlert tone="error">{loginError}</SspartAlert>}
                {sso && (
                    <SspartButton
                        href={config?.saml_enabled ? '/api/auth/saml/start' : '/api/auth/oidc/start'}
                        size="large">
                        Sign in with SSO
                    </SspartButton>
                )}
                {sso && config?.local_login_enabled && <Divider>or</Divider>}
                {config?.local_login_enabled && (
                    <Stack component="form" spacing={1} onSubmit={submit} noValidate>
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
                        <SspartButton
                            tone={sso ? 'neutral' : 'brand'}
                            variant={sso ? 'outline' : 'solid'}
                            type="submit"
                            size="large"
                            disabled={login.isPending || !email || !password}>
                            Sign in
                        </SspartButton>
                    </Stack>
                )}
            </Stack>
        </AuthCard>
    );
}
