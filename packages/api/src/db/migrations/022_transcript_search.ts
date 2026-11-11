import type { Knex } from 'knex';

// Wave 5b transcript search: one short plain-text extract per finished run or
// terminal session, kept apart from `agent_runs`/`cli_sessions` so the
// tsvector never rides along on their `selectAll()` reads.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE transcript_search (
            id bigserial PRIMARY KEY,
            run_id text UNIQUE REFERENCES agent_runs(id) ON DELETE CASCADE,
            cli_session_id text UNIQUE REFERENCES cli_sessions(id) ON DELETE CASCADE,
            body text NOT NULL,
            tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', body)) STORED,
            indexed_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT transcript_search_one_source CHECK ((run_id IS NULL) <> (cli_session_id IS NULL))
        )
    `);
    await knex.raw('CREATE INDEX idx_transcript_search_tsv ON transcript_search USING gin (tsv)');
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw('DROP TABLE transcript_search');
}
