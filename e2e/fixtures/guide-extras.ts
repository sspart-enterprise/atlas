// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Sample rows for the guide stack that no API call can make without a real
// outside account: a finished assistant chat, tracker sources that have
// synced, teammates' notifications and last sign-ins. populate-guide.ts runs
// it once the people, projects and history exist.
import { encrypt } from '../../packages/api/src/services/crypto.js';
import { db } from '../../packages/api/src/db/kysely-client.js';

if (!/\/atlas_guide(\?|$)/.test(process.env['DATABASE_URL'] ?? '')) throw new Error('guide-extras only writes to atlas_guide');

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const users = await db.selectFrom('users').select(['id', 'email']).orderBy('created_at').execute();
const alex = users.find((u) => u.email.startsWith('alex@'))?.id;
if (!alex) throw new Error('run populate-guide.ts first');

for (const [i, u] of users.entries()) {
    await db.updateTable('users').set({ last_login_at: ago(20 + i * i * 95), ...(i > 1 ? { manager_id: users[i % 2]?.id ?? null } : {}) }).where('id', '=', u.id).execute();
}

const chat = async (title: string, minutes: number, turns: Array<[string, string]>) => {
    const { id } = await db.insertInto('chat_conversations').values({ user_id: alex, title, created_at: ago(minutes), updated_at: ago(minutes) } as never).returning('id').executeTakeFirstOrThrow();
    for (const [i, [role, content]] of turns.entries()) {
        await db
            .insertInto('chat_messages')
            .values({ conversation_id: id, role, content, created_at: ago(minutes - i), ...(role === 'assistant' ? { input_tokens: 5200 + i * 800, output_tokens: 240, model: 'claude-sonnet-5-5' } : {}) } as never)
            .execute();
    }
};
await chat('Plan for the release', 2900, [['user', 'What is left before we release notes-api 0.2.0?'], ['assistant', 'Two Tasks are open: **ACM-4** Export notes to Markdown and **ACM-5** Pin a note to the top of the list. Both are drafts, so nothing is working on them yet.']]);
await chat('Slow import', 1500, [['user', 'Who is working on the slow catalogue import?'], ['assistant', 'No one has it at the moment. The last run on it finished yesterday and its pull request is open.']]);
await chat('This week in Billing', 12, [
    ['user', 'What needs me in Billing this week?'],
    ['assistant', 'Three things need you in **Billing**:\n\n| Task | Waiting for |\n|---|---|\n| Prorate plan changes mid-cycle | Your answer: should a downgrade refund the difference? |\n| Fix the tax rate for digital goods in Ireland | Review of its pull request |\n| Lock closed accounting periods | Review of its pull request |\n\nThe first one has been waiting the longest, so I would start there.'],
    ['user', 'Remind me tomorrow at 9 to answer the first one.'],
    ['assistant', 'Done. I will remind you **tomorrow at 09:00** to answer the question on *Prorate plan changes mid-cycle*. You can change it on the Reminders page.'],
]);

await db
    .updateTable('org_settings')
    .set({
        linear_api_key_enc: encrypt('example-not-a-real-key'), linear_workspace: 'Acme', linear_key_owner: 'Alex Rivera',
        assistant_provider: 'anthropic', assistant_model: 'claude-sonnet-5-5', assistant_api_key_enc: encrypt('example-not-a-real-key'), assistant_daily_token_limit: 2_000_000,
    } as never)
    .where('id', '=', 1)
    .execute();

// Rows, not API calls: saving a source checks it against the tracker, and acme.atlassian.net is somebody's real site.
await db
    .updateTable('users')
    .set({ jira_site_url: 'https://acme.atlassian.net', jira_email: 'alex@acme.example', jira_api_token_enc: encrypt('example-not-a-real-token'), jira_enabled: false })
    .where('id', '=', alex)
    .execute();
const repo_ids = JSON.stringify(['acme-notes-api']);
const quick = await db.selectFrom('workflows').select('id').where('project_id', '=', 'acme-notes').where('name', 'like', 'Quick%').executeTakeFirstOrThrow();
await db.insertInto('jira_sources').values({ project_id: 'acme-notes', jql: 'project = NOTES AND labels = atlas AND statusCategory = "To Do"', workflow_id: quick.id, repo_ids, owner_user_id: alex } as never).execute();
await db.insertInto('linear_sources').values({ project_id: 'acme-notes', team_id: 'team-notes', team_key: 'NOTE', team_name: 'Notes', labels: JSON.stringify(['atlas']), workflow_id: quick.id, repo_ids, owner_user_id: alex } as never).execute();
await db.insertInto('github_issue_sources').values({ project_id: 'acme-notes', repo_id: 'acme-notes-api', labels: JSON.stringify(['atlas', 'ready']), workflow_id: quick.id, owner_user_id: alex } as never).execute();

const tasks = await db.selectFrom('items').select(['id', 'title', 'status', 'project_id']).where('type', '=', 'task').where('status', 'in', ['waiting_for_info', 'in_review', 'done']).where('is_test', '=', false).orderBy('updated_at', 'desc').limit(14).execute();
for (const [i, t] of tasks.entries()) {
    const [event_type, kind, message] =
        t.status === 'waiting_for_info' ? ['waiting_for_info', 'needs_you', `${t.id} is waiting for your answer: ${t.title}`]
        : t.status === 'in_review' ? ['in_review', 'needs_you', `${t.id} is ready for review: ${t.title}`]
        : ['done', 'update', `${t.id} is done: ${t.title}`];
    await db
        .insertInto('notifications')
        .values({ user_id: alex, event_type, kind, message, item_id: t.id, project_id: t.project_id, created_at: ago(35 + i * 140), read_at: i > 4 ? ago(20) : null, external_status: i === 9 ? 'failed' : 'sent', failure_reason: i === 9 ? 'Telegram did not answer within 10 s' : null, sent_external: i === 9 ? 0 : 1 } as never)
        .execute();
}
await db.destroy();
console.log('guide extras: chats, trackers, notifications');
