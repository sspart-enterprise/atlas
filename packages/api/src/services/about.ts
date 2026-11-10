import { readFileSync } from 'node:fs';
import { RUNNER_PROTOCOL_VERSION } from '@atlas/shared';
import { sql } from 'kysely';
import { db } from '../db/kysely-client.js';

export interface IAbout {
    version: string;
    commit: string | null;
    build_date: string | null;
    schema_version: string | null;
    node_version: string;
    runner_version: number;
}

const ROOT_PKG = new URL('../../../../package.json', import.meta.url);
const VERSION = (JSON.parse(readFileSync(ROOT_PKG, 'utf8')) as { version: string }).version;

export async function getAbout(): Promise<IAbout> {
    // Knex's own history table; it is not in the generated Kysely types.
    const { rows } = await sql<{ name: string }>`SELECT name FROM _knex_migrations ORDER BY name DESC LIMIT 1`.execute(db);
    const latest = rows[0];
    return {
        version: VERSION,
        // Baked into the image by the Dockerfile's build args; empty when built without them.
        commit: process.env['ATLAS_BUILD_SHA'] || null,
        build_date: process.env['ATLAS_BUILD_DATE'] || null,
        schema_version: latest?.name.replace(/\.(ts|js|sql)$/, '') ?? null,
        node_version: process.version,
        runner_version: RUNNER_PROTOCOL_VERSION,
    };
}
