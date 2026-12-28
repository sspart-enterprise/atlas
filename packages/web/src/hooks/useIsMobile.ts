import { useMediaQuery } from '@sspart/ui/hooks';

/** Below the theme's `md` breakpoint. */
export function useIsMobile(): boolean {
    return useMediaQuery('(max-width: 899.95px)');
}
