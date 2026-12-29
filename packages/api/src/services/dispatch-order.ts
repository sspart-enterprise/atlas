// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { sql, type SelectQueryBuilder } from 'kysely';

// Any select builder: only raw column refs are used, so row types do not matter
// (same precedent as `AnySelect` in authz.ts).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySelect = SelectQueryBuilder<any, any, any>;

/** The order Tasks start in: priority (urgent, high, normal, low; none ranks normal), then oldest `updated_at`. Dispatch and the Queue both sort through here. */
export function dispatchOrder<QB extends AnySelect>(q: QB): QB {
    // Items updated in one statement share updated_at; without a tie-break
    // the pick followed the plan (index vs heap order) and was not FIFO.
    return q
        .orderBy(sql`case i.priority when 'urgent' then 0 when 'high' then 1 when 'low' then 3 else 2 end`, 'asc')
        .orderBy('i.updated_at', 'asc')
        .orderBy('i.id', 'asc') as QB;
}
