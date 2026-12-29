// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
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
