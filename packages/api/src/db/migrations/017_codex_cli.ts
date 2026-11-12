import type { Knex } from 'knex';

// OpenAI Codex CLI becomes the fourth `cli` value, with its two seeded models.
const TABLES = ['agents', 'cli_models', 'cli_sessions', 'marketplace_agents'];

function cliCheck(table: string, clis: string[]): string {
    const values = clis.map((c) => `'${c}'::text`).join(', ');
    return `ALTER TABLE ${table} DROP CONSTRAINT ${table}_cli_check, ADD CONSTRAINT ${table}_cli_check CHECK (cli = ANY (ARRAY[${values}]))`;
}

export async function up(knex: Knex): Promise<void> {
    for (const t of TABLES) await knex.raw(cliCheck(t, ['claude', 'copilot', 'ollama', 'codex']));
    await knex.raw(`
        INSERT INTO cli_models (id, cli, model_name, note, sort_order) VALUES
            ('seed-codex-gpt-5-3-codex', 'codex', 'gpt-5.3-codex', 'Code-tuned. The default for Codex agents.', 1),
            ('seed-codex-gpt-5-4', 'codex', 'gpt-5.4', 'General reasoning.', 2)
        ON CONFLICT (cli, model_name) DO NOTHING
    `);
}

// Fails while a Codex agent, session or marketplace agent exists: a down that deleted them would lose work.
// Drops only 'codex' from each table's current CHECK, so a later CLI's rows
// (032 gemini) still pass when 017 is rolled back on its own.
export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM cli_models WHERE cli = 'codex'`);
    for (const t of TABLES) {
        const { rows } = await knex.raw(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ?`, [`${t}_cli_check`]);
        const clis = [...String(rows[0].def).matchAll(/'([^']+)'::text/g)].map((m) => m[1] as string).filter((c) => c !== 'codex');
        await knex.raw(cliCheck(t, clis));
    }
}
