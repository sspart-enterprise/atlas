import type { Knex } from 'knex';

// OpenCode becomes the sixth `cli` value, with one seeded model: the
// provider-qualified id the ADR 0048 spike ran (a local Ollama provider).
const TABLES = ['agents', 'cli_models', 'cli_sessions', 'marketplace_agents'];

function cliCheck(table: string, clis: string[]): string {
    const values = clis.map((c) => `'${c}'::text`).join(', ');
    return `ALTER TABLE ${table} DROP CONSTRAINT ${table}_cli_check, ADD CONSTRAINT ${table}_cli_check CHECK (cli = ANY (ARRAY[${values}]))`;
}

export async function up(knex: Knex): Promise<void> {
    for (const t of TABLES) await knex.raw(cliCheck(t, ['claude', 'copilot', 'ollama', 'codex', 'gemini', 'opencode']));
    await knex.raw(`
        INSERT INTO cli_models (id, cli, model_name, note, sort_order) VALUES
            ('seed-opencode-ollama-qwen', 'opencode', 'ollama/qwen2.5:7b', 'The default for OpenCode agents: a local Ollama model. Add your own provider/model ids.', 1)
        ON CONFLICT (cli, model_name) DO NOTHING
    `);
}

// Fails while an OpenCode agent, session or marketplace agent exists: a down that deleted them would lose work.
// Drops only 'opencode' from each CHECK, as 017's down does.
export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM cli_models WHERE cli = 'opencode'`);
    for (const t of TABLES) {
        const { rows } = await knex.raw(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = ?`, [`${t}_cli_check`]);
        const clis = [...String(rows[0].def).matchAll(/'([^']+)'::text/g)].map((m) => m[1] as string).filter((c) => c !== 'opencode');
        await knex.raw(cliCheck(t, clis));
    }
}
