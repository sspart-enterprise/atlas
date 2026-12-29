// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AtlasApiError } from '../api/api.js';
import { AuthCard } from '../components/AuthCard.js';
import { useAuthConfig, useLogin, useSetupStatus } from '../hooks/useAuth.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';

import { SspartTextField } from '@sspart/ui/inputs';

import { SspartStack, SspartDivider } from '@sspart/ui/layout';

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
            <SspartStack spacing={1}>
                {urlError && <SspartAlert tone="error">{urlError}</SspartAlert>}
                {loginError && <SspartAlert tone="error">{loginError}</SspartAlert>}
                {sso && (
                    <SspartButton
                        href={config?.saml_enabled ? '/api/auth/saml/start' : '/api/auth/oidc/start'}
                        size="large">
                        Sign in with SSO
                    </SspartButton>
                )}
                {sso && config?.local_login_enabled && <SspartDivider label='or' />}
                {config?.local_login_enabled && (
                    <SspartStack component="form" spacing={1} onSubmit={submit} noValidate>
                        <SspartTextField
                            label="Email"
                            type="email"
                            autoComplete="username"
                            value={email}
                            required
                            autoFocus
                            onChange={setEmail} />
                        <SspartTextField
                            label="Password"
                            type="password"
                            autoComplete="current-password"
                            value={password}
                            required
                            onChange={setPassword} />
                        <SspartButton
                            tone={sso ? 'neutral' : 'brand'}
                            variant={sso ? 'outline' : 'solid'}
                            type="submit"
                            size="large"
                            disabled={login.isPending || !email || !password}>
                            Sign in
                        </SspartButton>
                    </SspartStack>
                )}
            </SspartStack>
        </AuthCard>
    );
}
