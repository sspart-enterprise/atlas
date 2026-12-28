import { Link as RouterLink, useLocation } from 'react-router-dom';
import { SspartButton } from '@sspart/ui/button';

import { SspartEmptyState } from '@sspart/ui/feedback';

// A mistyped or stale link used to land silently on the Dashboard, which read
// as "the page I asked for is the Dashboard".
export function NotFound() {
    const { pathname } = useLocation();
    return (
        <SspartEmptyState
            titleAs='h1'
            size='page'
            icon='search'
            title="Page not found"
            description={`Nothing lives at ${pathname}.`}
            action={
                <SspartButton component={RouterLink} to="/">
                    Go to Dashboard
                </SspartButton>
            } />
    );
}
