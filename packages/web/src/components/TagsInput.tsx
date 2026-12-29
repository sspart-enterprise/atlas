// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { lazy, Suspense, type ComponentProps } from 'react';
import type { SspartTagsInput } from '@sspart/ui/autocomplete';
import { SspartSkeleton } from '@sspart/ui/loading';

// Loaded when first shown: it brings MUI's Autocomplete (10 KB), and most visits never edit a label.
const Loaded = lazy(async () => ({ default: (await import('@sspart/ui/autocomplete')).SspartTagsInput }));

export function TagsInput(props: ComponentProps<typeof SspartTagsInput>) {
    return (
        <Suspense fallback={<SspartSkeleton variant='rect' height={40} />}>
            <Loaded {...props} />
        </Suspense>
    );
}
