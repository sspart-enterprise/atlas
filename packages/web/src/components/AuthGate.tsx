import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import Box from '@mui/material/Box';
import { AtlasApiError } from '../api/api.js';
import { useMeQuery, useSetupStatus } from '../hooks/useAuth.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';
import { BrandedFallback } from './BrandedFallback.js';

export function AuthGate({ children }: { children: ReactNode }) {
    const setup = useSetupStatus();
    const me = useMeQuery();

    if (setup.data?.needs_setup) return <Navigate to="/setup" replace />;
    if (me.error instanceof AtlasApiError && me.error.status === 401) {
        return <Navigate to="/login" replace />;
    }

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
