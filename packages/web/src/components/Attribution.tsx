// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { lazy, Suspense, type ComponentProps } from 'react';
import type { SspartAttribution } from '@sspart/ui/brand';

// The artwork is 11 KB and is never what a page is waiting for.
const Loaded = lazy(async () => ({ default: (await import('@sspart/ui/brand')).SspartAttribution }));

/** "by SSPART", linked. Part of the attribution the licence asks to keep (NOTICE). */
export function Attribution(props: ComponentProps<typeof SspartAttribution>) {
    return (
        <Suspense fallback={null}>
            <Loaded {...props} />
        </Suspense>
    );
}
