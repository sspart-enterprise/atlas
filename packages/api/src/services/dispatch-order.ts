/** The order Tasks start in: oldest `updated_at` first. Dispatch and the Queue both sort through here. */
export function dispatchOrder<QB extends { orderBy(col: 'i.updated_at' | 'i.id', dir: 'asc'): QB }>(q: QB): QB {
    // Items updated in one statement share updated_at; without a tie-break
    // the pick followed the plan (index vs heap order) and was not FIFO.
    return q.orderBy('i.updated_at', 'asc').orderBy('i.id', 'asc');
}
