// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import { SspartErrorState } from '@sspart/ui/empty-state';
import { SspartErrorBoundary } from '@sspart/ui/error-boundary';

export function ErrorBoundary({ children, pageName }: { children: ReactNode; pageName?: string }) {
    return (
        <SspartErrorBoundary
            onError={(_error, info) => {
                if (import.meta.env.DEV) console.error('[ErrorBoundary]', info.componentStack);
            }}
            fallback={(error, reset) => (
                <SspartErrorState
                    title={pageName ? `${pageName} failed to load` : 'Something went wrong'}
                    description={error.message}
                    onRetry={reset}
                />
            )}
        >
            {children}
        </SspartErrorBoundary>
    );
}
