import { Link as RouterLink, useLocation } from 'react-router-dom';
import { HeroEmptyState } from '../components/HeroEmptyState.js';
import { COLOR } from '../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';

// A mistyped or stale link used to land silently on the Dashboard, which read
// as "the page I asked for is the Dashboard".
export function NotFound() {
    const { pathname } = useLocation();
    return (
        <HeroEmptyState
            titleComponent="h1"
            icon={<SspartIcon
                name='search'
                size={28}
                style={{
                    color: COLOR.brand.fg
                }} />}
            title="Page not found"
            description={`Nothing lives at ${pathname}.`}
            primaryAction={
                <SspartButton component={RouterLink} to="/">
                    Go to Dashboard
                </SspartButton>
            }
        />
    );
}
