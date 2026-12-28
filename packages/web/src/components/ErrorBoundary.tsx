import type { ReactNode } from 'react';
import { SspartErrorState } from '@sspart/ui/feedback';
import { SspartErrorBoundary } from '@sspart/ui/layout';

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
