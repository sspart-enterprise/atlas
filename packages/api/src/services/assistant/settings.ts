// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { AssistantProvider, IAssistantSettings, SetAssistantSettingsInput } from '@atlas/shared';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatOpenAI } from '@langchain/openai';
import { sql } from 'kysely';
import { db } from '../../db/kysely-client.js';
import { ApiError } from '../../utils/errors.js';
import { ollamaBaseUrl } from '../ollama-env.js';
import { open, seal } from '../user-preferences.js';

// ADR 0050 — the org's one assistant key, sealed in org_settings and
// write-only like the Linear key: no route returns it.

const DEFAULT_MODEL: Record<AssistantProvider, string> = {
    anthropic: 'claude-sonnet-5-5',
    openai: 'gpt-5',
    ollama: 'gpt-oss:20b-cloud',
};

export const NOT_CONFIGURED = 'An org admin has to set up the AI Assistant first (Admin → AI Assistant)';

interface IResolved {
    provider: AssistantProvider;
    model: string;
    /** Empty for `ollama`. */
    apiKey: string;
}

/** Ollama is on once saved (it sets the model); the vendors once a key is stored. */
function isConfigured(r: { assistant_provider: AssistantProvider; assistant_model: string | null; assistant_api_key_enc: string | null }): boolean {
    return r.assistant_provider === 'ollama' ? r.assistant_model !== null : !!r.assistant_api_key_enc;
}

async function row() {
    return db
        .selectFrom('org_settings')
        .select(['assistant_provider', 'assistant_model', 'assistant_api_key_enc', 'assistant_daily_token_limit'])
        .where('id', '=', 1)
        // The org_settings singleton is seeded with the schema.
        .executeTakeFirstOrThrow();
}

export async function getAssistantSettings(): Promise<IAssistantSettings> {
    const r = await row();
    return {
        configured: isConfigured(r),
        provider: r.assistant_provider,
        model: r.assistant_model ?? DEFAULT_MODEL[r.assistant_provider],
        daily_token_limit: r.assistant_daily_token_limit,
    };
}

/** Switching provider needs a new key: the old one belongs to the other vendor. */
export async function setAssistantSettings(input: SetAssistantSettingsInput): Promise<IAssistantSettings> {
    const current = await row();
    const providerChanged = current.assistant_provider !== input.provider;
    const keyless = input.provider === 'ollama';
    if (!keyless && !input.api_key && (providerChanged || !current.assistant_api_key_enc)) {
        throw new ApiError('validation_error', 'Enter the API key for this provider', 400);
    }
    await db
        .updateTable('org_settings')
        .set({
            assistant_provider: input.provider,
            assistant_model: input.model,
            ...(input.daily_token_limit !== undefined ? { assistant_daily_token_limit: input.daily_token_limit } : {}),
            // A vendor key has no use once the provider is Ollama.
            ...(keyless ? { assistant_api_key_enc: null } : input.api_key ? { assistant_api_key_enc: seal(input.api_key) } : {}),
        })
        .where('id', '=', 1)
        .execute();
    return getAssistantSettings();
}

/** Turns the assistant off: the key goes, and an Ollama setup (which has none) goes back to unset. */
export async function clearAssistantKey(): Promise<void> {
    await db.updateTable('org_settings').set({ assistant_provider: 'anthropic', assistant_model: null, assistant_api_key_enc: null }).where('id', '=', 1).execute();
}

async function resolved(): Promise<IResolved> {
    const r = await row();
    if (!isConfigured(r)) throw new ApiError('conflict', NOT_CONFIGURED, 409, { code: 'assistant_not_configured' });
    const apiKey = open(r.assistant_api_key_enc) ?? '';
    return { provider: r.assistant_provider, model: r.assistant_model ?? DEFAULT_MODEL[r.assistant_provider], apiKey };
}

// Chat is a low-effort route; effort is a 400 on models before Opus 4.5 / Sonnet 4.6 (an admin may pick any id).
const EFFORT_MODELS = /^claude-(opus-4-[5-9]|sonnet-4-6|(opus|sonnet|haiku|fable|mythos)-5)/;

type ModelFactory = (c: IResolved) => BaseChatModel;

const realModel: ModelFactory = (c) =>
    // Ollama speaks the OpenAI API under /v1; its `:cloud` models go through the local daemon's sign-in.
    c.provider === 'ollama'
        ? new ChatOpenAI({ model: c.model, apiKey: 'ollama', configuration: { baseURL: `${ollamaBaseUrl().replace(/\/$/, '')}/v1` } })
        : c.provider === 'openai'
        ? new ChatOpenAI({ model: c.model, apiKey: c.apiKey, ...(process.env['ATLAS_OPENAI_BASE_URL'] ? { configuration: { baseURL: process.env['ATLAS_OPENAI_BASE_URL'] } } : {}) })
        : new ChatAnthropic({ model: c.model, apiKey: c.apiKey, ...(EFFORT_MODELS.test(c.model) ? { outputConfig: { effort: 'low' as const } } : {}), ...(process.env['ATLAS_ANTHROPIC_BASE_URL'] ? { anthropicApiUrl: process.env['ATLAS_ANTHROPIC_BASE_URL'] } : {}) });

let factory: ModelFactory = realModel;

/** Tests swap in a scripted model; null restores the real one. */
export function setChatModelFactoryForTests(f: ModelFactory | null): void {
    factory = f ?? realModel;
}

/** Refuses a turn once the person has spent the org's 24-hour token cap (input + output). */
export async function assertWithinDailyTokens(userId: string): Promise<void> {
    const limit = (await row()).assistant_daily_token_limit;
    if (limit === null) return;
    const used = await db
        .selectFrom('chat_messages as m')
        .innerJoin('chat_conversations as c', 'c.id', 'm.conversation_id')
        .select((eb) => eb.fn.coalesce(eb.fn.sum<number>(sql<number>`coalesce(m.input_tokens, 0) + coalesce(m.output_tokens, 0)`), sql<number>`0`).as('used'))
        .where('c.user_id', '=', userId)
        .where('m.created_at', '>', sql<string>`now() - interval '24 hours'`)
        .executeTakeFirstOrThrow();
    if (Number(used.used) >= limit) {
        throw new ApiError('rate_limited', `You have used today's assistant allowance (${limit.toLocaleString('en-US')} tokens). It frees up over the next 24 hours.`, 429);
    }
}

export async function chatModel(): Promise<BaseChatModel> {
    return factory(await resolved());
}

/** One tiny call, so a wrong key or model fails in Admin rather than mid-conversation. */
export async function testAssistant(): Promise<{ ok: boolean; message: string }> {
    try {
        const model = await chatModel();
        await model.invoke('Reply with the single word: ok');
        return { ok: true, message: 'The provider answered.' };
    } catch (err) {
        if (err instanceof ApiError) throw err;
        return { ok: false, message: (err as Error).message.slice(0, 500) };
    }
}
