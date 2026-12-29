// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { itemWorkCols, scopeProjects, visibleProjectIds, workScope, workWhere } from '../services/authz.js';
import type { App } from '../http/app.js';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';

// Task 1 — per-project labels autocomplete. The Search page (Task 2)
// and the item-detail Labels editor both call this to surface known
// values without listing every item. Cheap query: a DISTINCT over
// `jsonb_array_elements_text(labels)` filtered by `project_id`. The
// GIN index from migration 083 lets PG pick the matching rows quickly.
//
// Read-only; the web client calls this directly to populate autocompletes.

export async function labelsRoutes(app: App): Promise<void> {
    app.get('/api/labels', async (req, reply) => {
        const q = req.query as { project_id?: string };
        let query = db
            .selectFrom('items_live')
            .select(sql<string>`DISTINCT jsonb_array_elements_text(labels)`.as('label'));
        if (q.project_id) {
            query = query.where('project_id', '=', q.project_id);
        }
        query = scopeProjects(query, 'project_id', await visibleProjectIds(req)).where(workWhere(await workScope(req), ...itemWorkCols('items_live')));
        const rows = await query.execute();
        const labels = rows
            .map((r) => (r as unknown as { label: string }).label)
            .filter((l): l is string => typeof l === 'string' && l.length > 0)
            .sort((a, b) => a.localeCompare(b));
        return reply.send({ labels });
    });
}
