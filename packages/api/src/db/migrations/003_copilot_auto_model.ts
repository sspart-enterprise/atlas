import type { Knex } from 'knex';

// Some Copilot plans refuse every named model and run only with `--model auto`,
// which lets Copilot pick. Without this row no agent can select it.
export async function up(knex: Knex): Promise<void> {
    await knex('cli_models')
        .insert({ id: 'seed-copilot-auto', cli: 'copilot', model_name: 'auto', note: 'Copilot picks the model. Works on every plan; ignores reasoning effort.', sort_order: 0 })
        .onConflict(['cli', 'model_name'])
        .ignore();
}

export async function down(knex: Knex): Promise<void> {
    await knex('cli_models').where({ id: 'seed-copilot-auto' }).delete();
}
