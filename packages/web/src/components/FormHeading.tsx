import { type ReactNode } from 'react';
import { SspartText } from '@sspart/ui/layout';

// Shared section-header for modals and forms. Pure type primitive — does not
// own spacing; the caller's layout controls margin.
export function FormHeading({ children, id }: { children: ReactNode; id?: string }) {
    return (
        <SspartText variant='h6' as='p' id={id}>
            {children}
        </SspartText>
    );
}
