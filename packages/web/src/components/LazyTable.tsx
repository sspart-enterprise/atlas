import { lazy, Suspense } from 'react';
import { SspartSkeleton } from '@sspart/ui/loading';
import type { SspartTableProps } from '@sspart/ui/table';

const Table = lazy(() => import('@sspart/ui/table').then((m) => ({ default: m.SspartTable })));

/** `SspartTable` on a chunk of its own: the page shows first, its table a moment later (ADR 0063). */
export function LazyTable<R extends object>(props: SspartTableProps<R>) {
    return (
        <Suspense fallback={<SspartSkeleton variant="table" count={5} />}>
            {/* lazy() drops the row type; the props above keep it for callers. */}
            <Table {...(props as unknown as SspartTableProps<object>)} />
        </Suspense>
    );
}
