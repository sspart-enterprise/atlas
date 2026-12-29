// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { ReactNode } from 'react';
import { SspartBreadcrumbs, SspartStack, type SspartCrumb } from '@sspart/ui/layout';
import { RouterLink } from './RouterLink.js';

export type BreadcrumbItem = SspartCrumb;

/**
 * The trail above a page's title. Only pages with a parent show one (a sub-page or a detail page);
 * on top-level pages the sidenav already says where you are.
 */
export function Breadcrumb({ items, after }: { items: BreadcrumbItem[]; after?: ReactNode }) {
    return (
        <SspartStack direction="row" spacing={0.5} sx={{ alignItems: 'center', mb: 1 }}>
            <SspartBreadcrumbs items={items} LinkComponent={RouterLink} />
            {after}
        </SspartStack>
    );
}
