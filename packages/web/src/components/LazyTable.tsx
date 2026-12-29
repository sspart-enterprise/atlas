// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { lazy, Suspense, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import { SspartSkeleton } from '@sspart/ui/loading';
import type { SspartTableProps } from '@sspart/ui/table';
import { COLOR } from '../theme/colors.js';
import { TextLink } from './RouterLink.js';

const Table = lazy(() => import('@sspart/ui/table').then((m) => ({ default: m.SspartTable })));

/** `SspartTable` on a chunk of its own: the page shows first, its table a moment later (ADR 0063). */
export function LazyTable<R extends object>(props: SspartTableProps<R>) {
    return (
        <Suspense fallback={<SspartSkeleton variant="table" count={5} />}>
            {/* lazy() drops the row type; the props above keep it for callers. */}
            <Box sx={{ '& .ss-card': { position: 'relative', '&:active': { background: COLOR.neutral.bg } } }}>
                <Table {...(props as unknown as SspartTableProps<object>)} />
            </Box>
        </Suspense>
    );
}

/** A phone card's title: a link that covers the whole card. The table's own `onRowClick` makes each card a
 *  button inside a list, which screen readers reject (axe aria-required-children). */
export function CardLink({ href, children }: { href: string; children: ReactNode }) {
    return (
        <TextLink
            to={href}
            underline="none"
            sx={{
                '&&': { color: COLOR.text.primary },
                '&::after': { content: '""', position: 'absolute', inset: 0 },
            }}
        >
            {children}
        </TextLink>
    );
}
