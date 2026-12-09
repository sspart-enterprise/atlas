import type { Knex } from 'knex';

// Runner protocol 7: `runner_jobs.type` gains `step.exec` (an HTTP or Extract
// step run on the runner's network and checkout).
const P4_TYPES = ['checkout.prepare', 'agent.run', 'command.run', 'git.op', 'terminal', 'prompt.oneshot', 'local.rpc', 'repo.op'];
const P7_TYPES = [...P4_TYPES, 'step.exec'];

function typeCheck(types: string[]): string {
    return `ALTER TABLE runner_jobs ADD CONSTRAINT runner_jobs_type_check CHECK (type = ANY (ARRAY[${types.map((t) => `'${t}'`).join(', ')}]))`;
}

export async function up(knex: Knex): Promise<void> {
    await knex.raw(`ALTER TABLE runner_jobs DROP CONSTRAINT runner_jobs_type_check`);
    await knex.raw(typeCheck(P7_TYPES));
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DELETE FROM runner_jobs WHERE type = 'step.exec'`);
    await knex.raw(`ALTER TABLE runner_jobs DROP CONSTRAINT runner_jobs_type_check`);
    await knex.raw(typeCheck(P4_TYPES));
}
