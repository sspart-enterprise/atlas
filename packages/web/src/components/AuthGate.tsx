import { Suspense, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import { AtlasApiError } from '../api/api.js';
import { useLogout, useMeQuery, useSetupStatus } from '../hooks/useAuth.js';
import { COLOR } from '../theme/colors.js';
import { BrandedFallback } from './BrandedFallback.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartText } from '@sspart/ui/layout';

// Only a person whose password an admin set sees it: kept out of the startup bundle.
const ChangePasswordForm = lazyNamed(() => import('./ChangePasswordForm.js'), 'ChangePasswordForm');

export function AuthGate({ children }: { children: ReactNode }) {
    const setup = useSetupStatus();
    const me = useMeQuery();

    if (setup.data?.needs_setup) return <Navigate to="/setup" replace />;
    if (me.error instanceof AtlasApiError && me.error.status === 401) {
        return <Navigate to="/login" replace />;
    }
    // An admin set this password: nothing else opens (the API refuses it too) until it is replaced.
    if (me.data?.must_change_password) return <ForcedPasswordChange />;

    // The shell renders during the checks too, hidden, so the route's code
    // chunk and API calls start now instead of after them (ADR 0030). The
    // wrapper keeps the route at one tree position, so revealing it never
    // remounts it; `display: contents` keeps the wrapper out of layout.
    const isLoading = setup.isLoading || me.isLoading;
    return (
        <>
            {isLoading && (
                <Box
                    sx={{
                        minHeight: '100vh',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: COLOR.bg.surface,
                    }}
                >
                    <BrandedFallback />
                </Box>
            )}
            <Box
                sx={{ display: isLoading ? 'none' : 'contents' }}
                aria-hidden={isLoading || undefined}
            >
                {children}
            </Box>
        </>
    );
}

function ForcedPasswordChange() {
    const logout = useLogout();
    return (
        <Box
            sx={{
                minHeight: '100vh',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: COLOR.bg.surface,
                px: 1,
            }}
        >
            <Box
                sx={{
                    width: '100%',
                    maxWidth: 400,
                    p: 2,
                    borderRadius: '12px',
                    border: `1px solid ${COLOR.border.base}`,
                    background: COLOR.bg.elevated,
                }}
            >
                <SspartText
                    variant='h4'
                    as='h1'
                    sx={{
                        mb: 0.5
                    }}>
                    Set a new password
                </SspartText>
                <SspartText
                    variant='body3'
                    tone='secondary'
                    sx={{
                        mb: 1.5
                    }}>
                    An admin set your current password. Choose your own to continue.
                </SspartText>
                {/* Holds the form's height while its chunk loads, so Sign out does not jump. */}
                <Suspense fallback={<Box sx={{ minHeight: 244 }} />}>
                    <ChangePasswordForm />
                </Suspense>
                <Box
                    sx={{
                        mt: 1
                    }}>
                    <SspartButton
                        tone='neutral'
                        variant='ghost'
                        size="small"
                        onClick={() => logout.mutate(undefined, { onSettled: () => window.location.assign('/login') })}>
                        Sign out
                    </SspartButton>
                </Box>
            </Box>
        </Box>
    );
}
