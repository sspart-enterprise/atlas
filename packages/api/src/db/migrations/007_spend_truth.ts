import type { Knex } from 'knex';

// Owner rulings 2026-10-30:
// (a) spend counts every FINISHED run — completed, error, cancelled, setup_failed
//     agent runs; closed and errored terminal sessions. The partial cover indexes
//     move to that predicate (same names), and an errored session gets a
//     `closed_at` so it lands in a window like a closed one.
// (b) deleting an agent keeps its runs and their spend: `agent_runs.agent_id`
//     becomes nullable ON DELETE SET NULL, and `agent_name` (stamped on insert by
//     a trigger, backfilled here) names a run whose agent is gone.
// Also: `memory_regenerations.cost_usd`, the price of a memory rewrite.
const FINISHED_RUN = `status = ANY (ARRAY['completed'::text, 'error'::text, 'cancelled'::text, 'setup_failed'::text])`;
const FINISHED_SESSION = `status = ANY (ARRAY['closed'::text, 'errored'::text])`;
const RUN_COVER = 'total_cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens';

async function spendIndexes(knex: Knex, run: string, session: string): Promise<void> {
    await knex.raw(`DROP INDEX idx_agent_runs_completed_cover, idx_agent_runs_item_completed_cover, idx_agent_runs_total_cost, idx_cli_sessions_closed_cover`);
    await knex.raw(
        `CREATE INDEX idx_agent_runs_completed_cover ON agent_runs (completed_at) INCLUDE (${RUN_COVER}, agent_id, project_id, item_id, cli, model) WHERE ((${run}) AND (completed_at IS NOT NULL))`,
    );
    await knex.raw(`CREATE INDEX idx_agent_runs_item_completed_cover ON agent_runs (item_id) INCLUDE (${RUN_COVER}, completed_at) WHERE (${run})`);
    await knex.raw(`CREATE INDEX idx_agent_runs_total_cost ON agent_runs (total_cost_usd DESC) WHERE ((${run}) AND (total_cost_usd IS NOT NULL))`);
    await knex.raw(
        `CREATE INDEX idx_cli_sessions_closed_cover ON cli_sessions (closed_at) INCLUDE (${RUN_COVER}, cli, model, project_id) WHERE ((${session}) AND (closed_at IS NOT NULL))`,
    );
}

export async function up(knex: Knex): Promise<void> {
    await spendIndexes(knex, FINISHED_RUN, FINISHED_SESSION);
    await knex.raw(`UPDATE cli_sessions SET closed_at = updated_at WHERE status = 'errored' AND closed_at IS NULL`);

    await knex.raw(`ALTER TABLE agent_runs ADD COLUMN agent_name text`);
    await knex.raw(`UPDATE agent_runs r SET agent_name = a.name FROM agents a WHERE a.id = r.agent_id`);
    await knex.raw(`ALTER TABLE agent_runs ALTER COLUMN agent_id DROP NOT NULL`);
    await knex.raw(`ALTER TABLE agent_runs DROP CONSTRAINT agent_runs_agent_id_fkey`);
    await knex.raw(`ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE SET NULL`);
    await knex.raw(`
        CREATE FUNCTION agent_runs_stamp_agent_name() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.agent_name IS NULL AND NEW.agent_id IS NOT NULL THEN
                SELECT name INTO NEW.agent_name FROM agents WHERE id = NEW.agent_id;
            END IF;
            RETURN NEW;
        END $$
    `);
    await knex.raw(`CREATE TRIGGER agent_runs_stamp_agent_name BEFORE INSERT ON agent_runs FOR EACH ROW EXECUTE FUNCTION agent_runs_stamp_agent_name()`);

    await knex.raw(`ALTER TABLE memory_regenerations ADD COLUMN cost_usd double precision`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE memory_regenerations DROP COLUMN cost_usd`);
    await knex.raw(`DROP TRIGGER agent_runs_stamp_agent_name ON agent_runs`);
    await knex.raw(`DROP FUNCTION agent_runs_stamp_agent_name()`);
    // Runs whose agent is gone cannot satisfy NOT NULL again.
    await knex.raw(`DELETE FROM agent_runs WHERE agent_id IS NULL`);
    await knex.raw(`ALTER TABLE agent_runs DROP CONSTRAINT agent_runs_agent_id_fkey`);
    await knex.raw(`ALTER TABLE agent_runs ADD CONSTRAINT agent_runs_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE`);
    await knex.raw(`ALTER TABLE agent_runs ALTER COLUMN agent_id SET NOT NULL`);
    await knex.raw(`ALTER TABLE agent_runs DROP COLUMN agent_name`);
    await spendIndexes(knex, `status = 'completed'::text`, `status = 'closed'::text`);
}
