import { type ReactNode } from 'react';
import { SspartText } from '@sspart/ui/layout';

// Shared section-header for modals and forms. Pure type primitive — does not
// own spacing; the caller's layout controls margin. Replaces the
// `<Typography sx={{ fontSize: 16, fontWeight: 600, color: ATLAS_PALETTE.slate }}>`
// snippet repeated across ~10 sites.
export function FormHeading({ children, id }: { children: ReactNode; id?: string }) {
    return (
        <SspartText variant='h6' as='p' id={id}>
            {children}
        </SspartText>
    );
}
