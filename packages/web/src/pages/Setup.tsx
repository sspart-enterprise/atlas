// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link as RouterLink, useLocation, useNavigate } from 'react-router-dom';
import { AtlasApiError, type SetupInput } from '../api/api.js';
import { AuthCard } from '../components/AuthCard.js';
import { useCompleteSetup } from '../hooks/useAuth.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartTextField, SspartAutocomplete } from '@sspart/ui/inputs';

import { SspartText, SspartStack } from '@sspart/ui/layout';

const STEPS = ['Setup token', 'Admin account', 'Organisation'];
const MIN_PASSWORD = 12;
const BROWSER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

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
    const { hash } = useLocation();
    // The trial link carries the token in the fragment (never sent to a server or logged).
    const [token, setToken] = useState(() => new URLSearchParams(hash.slice(1)).get('token') ?? '');
    useEffect(() => {
        // Drop the fragment from the address bar so the token is not left in history.
        if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }, []);
    const [admin, setAdmin] = useState({ email: '', display_name: '', password: '' });
    const [orgName, setOrgName] = useState('');
    const [timezone, setTimezone] = useState(BROWSER_ZONE);

    const next = () => setStep((s) => s + 1);
    const back = () => setStep((s) => s - 1);
    const adminComplete =
        !!admin.email && !!admin.display_name.trim() && admin.password.length >= MIN_PASSWORD;

    const finish = () => {
        const body: SetupInput = {
            setup_token: token,
            admin,
            org_name: orgName,
            scheduling_timezone: timezone,
        };
        complete.mutate(body, {
            onSuccess: () => navigate('/', { replace: true }),
            // Send the admin back to the step that holds the bad value.
            onError: (err) => {
                if (err instanceof AtlasApiError && err.status === 401) setStep(0);
            },
        });
    };

    // Enter submits the form, so every step's primary action lives here and
    // its button is the form's submit button, under the same rule that enables it.
    const canAdvance = [
        !!token.trim(),
        adminComplete,
        !!orgName.trim() && !complete.isPending,
    ][step];
    const onSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (!canAdvance) return;
        if (step === 2) finish();
        else next();
    };

    const errorCopy = setupErrorCopy(complete.error);
    const alreadyDone = complete.error instanceof AtlasApiError && complete.error.status === 409;

    return (
        <AuthCard title="Set up Atlas" width={560}>
            <SspartText
                variant='body3'
                tone='secondary'
                align='center'
                sx={{
                    mb: 1.5
                }}>
                Step {step + 1} of {STEPS.length}: {STEPS[step]}
            </SspartText>
            <SspartStack component="form" spacing={1} onSubmit={onSubmit} noValidate>
                {step === 0 && (
                    <SspartTextField
                        label="Setup token"
                        value={token}
                        autoFocus
                        required
                        hint="Printed in the server log the first time Atlas starts."
                        onChange={setToken} />
                )}
                {step === 1 && (
                    <>
                        <SspartTextField
                            label="Email"
                            type="email"
                            autoComplete="username"
                            autoFocus
                            value={admin.email}
                            required
                            onChange={(v) => setAdmin({ ...admin, email: v })} />
                        <SspartTextField
                            label="Your name"
                            value={admin.display_name}
                            required
                            onChange={(v) => setAdmin({ ...admin, display_name: v })} />
                        <SspartTextField
                            label="Password"
                            type="password"
                            autoComplete="new-password"
                            value={admin.password}
                            required
                            hint={`At least ${MIN_PASSWORD} characters. This is the break-glass account if single sign-on is down.`}
                            onChange={(v) => setAdmin({ ...admin, password: v })} />
                    </>
                )}
                {step === 2 && (
                    <>
                        <SspartTextField
                            label="Organisation name"
                            value={orgName}
                            autoFocus
                            required
                            onChange={setOrgName} />
                        <SspartAutocomplete
                            label="Timezone"
                            hint="Schedules run on this clock."
                            options={zones}
                            value={timezone}
                            onChange={(v) => v && setTimezone(v)}
                            getLabel={(z) => z}
                            clearable={false}
                        />
                        <SspartAlert>Single sign-on is set up after you sign in, under Admin → SSO. It
                                                        supports OpenID Connect and SAML 2.0.
                                                    </SspartAlert>
                    </>
                )}

                {errorCopy && (
                    <SspartAlert
                        tone="error"
                        action={
                            alreadyDone ? (
                                <SspartButton
                                    tone='neutral'
                                    variant='ghost'
                                    component={RouterLink}
                                    to="/login"
                                    size="small">
                                    Sign in
                                </SspartButton>
                            ) : undefined
                        }>
                        {errorCopy}
                    </SspartAlert>
                )}

                <SspartStack direction="row" spacing={0.5} sx={{ justifyContent: 'flex-end' }}>
                    {step > 0 && <SspartButton tone='neutral' variant='ghost' onClick={back}>Back</SspartButton>}
                    <SspartButton type="submit" disabled={!canAdvance}>
                        {step === 2 ? 'Finish setup' : 'Next'}
                    </SspartButton>
                </SspartStack>
            </SspartStack>
        </AuthCard>
    );
}
