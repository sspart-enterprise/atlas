// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, it, expect } from 'vitest';
import {
    CliSessionCreateSchema,
    CliSessionStandaloneCreateSchema,
    CreateCliModelSchema,
    CreateItemExternalLinkSchema,
    UpdateAgentSchema,
    UpdateConfigRepoSchema,
    UpdatePreferencesSchema,
    UpdateTaskSchema,
} from './index.js';

describe('model names', () => {
    it.each(['sonnet', 'claude-opus-5-5[1m]', 'qwen2.5-coder:7b', 'ollama/qwen2.5:7b', 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'gpt-oss:20b-cloud'])(
        'accepts %s',
        (model) => {
            expect(CliSessionCreateSchema.safeParse({ project_id: 'p', model }).success).toBe(true);
            expect(CreateCliModelSchema.safeParse({ cli: 'claude', model_name: model }).success).toBe(true);
        }
    );

    it.each(['sonnet&calc', 'a|b', 'a b', 'x"y', '%PATH%', 'a^b', 'a>b', '(x)', 'a!b'])('refuses cmd metacharacters in %s', (model) => {
        expect(CliSessionCreateSchema.safeParse({ project_id: 'p', model }).success).toBe(false);
        expect(CliSessionStandaloneCreateSchema.safeParse({ folder_path: '/x', model }).success).toBe(false);
        expect(UpdateAgentSchema.safeParse({ model }).success).toBe(false);
        expect(CreateCliModelSchema.safeParse({ cli: 'claude', model_name: model }).success).toBe(false);
    });
});

describe('links and webhooks', () => {
    it('refuses a non-https personal webhook, keeps null', () => {
        expect(UpdatePreferencesSchema.safeParse({ notify_webhook: 'http://hook' }).success).toBe(false);
        expect(UpdatePreferencesSchema.safeParse({ notify_webhook: 'https://hook/x' }).success).toBe(true);
        expect(UpdatePreferencesSchema.safeParse({ notify_webhook: null }).success).toBe(true);
        // Plain http only on loopback (the e2e fakes); guardedFetch refuses even that outside a test run.
        expect(UpdatePreferencesSchema.safeParse({ notify_webhook: 'http://127.0.0.1:6080/teams-ok' }).success).toBe(true);
        expect(UpdatePreferencesSchema.safeParse({ notify_webhook: 'http://127.0.0.1.evil.test/x' }).success).toBe(false);
    });

    it('refuses a javascript: pr_url or external link', () => {
        expect(UpdateTaskSchema.safeParse({ pr_url: 'javascript:alert(1)' }).success).toBe(false);
        expect(UpdateTaskSchema.safeParse({ pr_url: 'https://github.com/o/r/pull/1' }).success).toBe(true);
        expect(UpdateTaskSchema.safeParse({ pr_url: null }).success).toBe(true);
        expect(CreateItemExternalLinkSchema.safeParse({ link_kind: 'pull_request', url: 'javascript:alert(1)' }).success).toBe(false);
        expect(CreateItemExternalLinkSchema.safeParse({ link_kind: 'pull_request', url: 'http://git.local/pr/1' }).success).toBe(true);
    });
});

describe('branch names', () => {
    it('a terminal branch follows the worktree shape', () => {
        expect(CliSessionCreateSchema.safeParse({ project_id: 'p', branch_name: 'atlas/terminal/x' }).success).toBe(true);
        expect(CliSessionCreateSchema.safeParse({ project_id: 'p', branch_name: '--upload-pack=x' }).success).toBe(false);
    });

    it('a config-repo branch cannot start with a dash', () => {
        const base = { repo_url: null, credential_id: null, interval_minutes: 60 };
        expect(UpdateConfigRepoSchema.safeParse({ ...base, branch: 'main' }).success).toBe(true);
        expect(UpdateConfigRepoSchema.safeParse({ ...base, branch: '--upload-pack=x' }).success).toBe(false);
    });
});
