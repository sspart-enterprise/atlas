import { Suspense, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { AtlasApiError } from '../api/api.js';
import { useLogout, useMeQuery, useSetupStatus } from '../hooks/useAuth.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { BrandedFallback } from './BrandedFallback.js';
import { lazyNamed } from '../utils/lazyNamed.js';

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
                        background: ATLAS_PALETTE.pageBg,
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
                background: ATLAS_PALETTE.pageBg,
                px: 2,
            }}
        >
            <Box
                sx={{
                    width: '100%',
                    maxWidth: 400,
                    p: 4,
                    borderRadius: '12px',
                    border: `1px solid ${ATLAS_PALETTE.slate12}`,
                    background: ATLAS_PALETTE.surfaceRaised,
                }}
            >
                <Typography component="h1" sx={{ fontSize: 20, fontWeight: 600, mb: 1 }}>
                    Set a new password
                </Typography>
                <Typography sx={{ fontSize: 13, color: ATLAS_PALETTE.slate60, mb: 3 }}>
                    An admin set your current password. Choose your own to continue.
                </Typography>
                {/* Holds the form's height while its chunk loads, so Sign out does not jump. */}
                <Suspense fallback={<Box sx={{ minHeight: 244 }} />}>
                    <ChangePasswordForm />
                </Suspense>
                <Button
                    size="small"
                    sx={{ mt: 2 }}
                    onClick={() => logout.mutate(undefined, { onSettled: () => window.location.assign('/login') })}
                >
                    Sign out
                </Button>
            </Box>
        </Box>
    );
}
