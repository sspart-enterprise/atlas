import type { Knex } from 'knex';

// Golden-set scorecards (ADR 0023): one row per `eval:score` run or imported
// results file, kept as a snapshot so it reads the same after the runs go.
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE eval_scorecards (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            label text NOT NULL DEFAULT '',
            generated_at timestamptz NOT NULL,
            atlas_version text,
            source text NOT NULL CHECK (source IN ('score', 'import')),
            scope jsonb NOT NULL,
            totals jsonb NOT NULL,
            agents jsonb NOT NULL,
            runs jsonb NOT NULL,
            versions jsonb NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            CONSTRAINT eval_scorecards_once UNIQUE (generated_at, label)
        )
    `);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw('DROP TABLE eval_scorecards');
}
