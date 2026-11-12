import type { Knex } from 'knex';

// Google's Gemini CLI becomes the fifth `cli` value, with its two seeded models:
// DEFAULT_GEMINI_MODEL and DEFAULT_GEMINI_FLASH_MODEL in @google/gemini-cli 0.68.0's source.
const TABLES = ['agents', 'cli_models', 'cli_sessions', 'marketplace_agents'];

function cliCheck(table: string, clis: string[]): string {
    const values = clis.map((c) => `'${c}'::text`).join(', ');
    return `ALTER TABLE ${table} DROP CONSTRAINT ${table}_cli_check, ADD CONSTRAINT ${table}_cli_check CHECK (cli = ANY (ARRAY[${values}]))`;
}

export async function up(knex: Knex): Promise<void> {
    for (const t of TABLES) await knex.raw(cliCheck(t, ['claude', 'copilot', 'ollama', 'codex', 'gemini']));
    await knex.raw(`
        INSERT INTO cli_models (id, cli, model_name, note, sort_order) VALUES
            ('seed-gemini-pro', 'gemini', 'gemini-2.5-pro', 'The default for Gemini agents.', 1),
            ('seed-gemini-flash', 'gemini', 'gemini-3.5-flash', 'Faster and cheaper.', 2)
        ON CONFLICT (cli, model_name) DO NOTHING
    `);
}

// Fails while a Gemini agent, session or marketplace agent exists: a down that deleted them would lose work.
export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM cli_models WHERE cli = 'gemini'`);
    for (const t of TABLES) await knex.raw(cliCheck(t, ['claude', 'copilot', 'ollama', 'codex']));
}
