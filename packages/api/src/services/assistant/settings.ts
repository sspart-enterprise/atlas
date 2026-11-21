import type { AssistantProvider, IAssistantSettings, SetAssistantSettingsInput } from '@atlas/shared';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatOpenAI } from '@langchain/openai';
import { db } from '../../db/kysely-client.js';
import { ApiError } from '../../utils/errors.js';
import { ollamaBaseUrl } from '../ollama-env.js';
import { open, seal } from '../user-preferences.js';

// ADR 0050 — the org's one assistant key, sealed in org_settings and
// write-only like the Linear key: no route returns it.

export const DEFAULT_MODEL: Record<AssistantProvider, string> = {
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
function isConfigured(r: { assistant_provider: AssistantProvider; assistant_model: string | null; assistant_api_key_enc: string | null } | undefined): boolean {
    if (!r) return false;
    return r.assistant_provider === 'ollama' ? r.assistant_model !== null : !!r.assistant_api_key_enc;
}

async function row() {
    return db
        .selectFrom('org_settings')
        .select(['assistant_provider', 'assistant_model', 'assistant_api_key_enc'])
        .where('id', '=', 1)
        .executeTakeFirst();
}

export async function getAssistantSettings(): Promise<IAssistantSettings> {
    const r = await row();
    const provider = r?.assistant_provider ?? 'anthropic';
    return { configured: isConfigured(r), provider, model: r?.assistant_model ?? DEFAULT_MODEL[provider] };
}

/** Switching provider needs a new key: the old one belongs to the other vendor. */
export async function setAssistantSettings(input: SetAssistantSettingsInput): Promise<IAssistantSettings> {
    const current = await row();
    const providerChanged = (current?.assistant_provider ?? 'anthropic') !== input.provider;
    const keyless = input.provider === 'ollama';
    if (!keyless && !input.api_key && (providerChanged || !current?.assistant_api_key_enc)) {
        throw new ApiError('validation_error', 'Enter the API key for this provider', 400);
    }
    await db
        .updateTable('org_settings')
        .set({
            assistant_provider: input.provider,
            assistant_model: input.model,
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
    if (!r || !isConfigured(r)) throw new ApiError('conflict', NOT_CONFIGURED, 409, { code: 'assistant_not_configured' });
    const apiKey = open(r.assistant_api_key_enc) ?? '';
    return { provider: r.assistant_provider, model: r.assistant_model ?? DEFAULT_MODEL[r.assistant_provider], apiKey };
}

type ModelFactory = (c: IResolved) => BaseChatModel;

const realModel: ModelFactory = (c) =>
    // Ollama speaks the OpenAI API under /v1; its `:cloud` models go through the local daemon's sign-in.
    c.provider === 'ollama'
        ? new ChatOpenAI({ model: c.model, apiKey: 'ollama', configuration: { baseURL: `${ollamaBaseUrl().replace(/\/$/, '')}/v1` } })
        : c.provider === 'openai'
        ? new ChatOpenAI({ model: c.model, apiKey: c.apiKey, ...(process.env['ATLAS_OPENAI_BASE_URL'] ? { configuration: { baseURL: process.env['ATLAS_OPENAI_BASE_URL'] } } : {}) })
        : new ChatAnthropic({ model: c.model, apiKey: c.apiKey, ...(process.env['ATLAS_ANTHROPIC_BASE_URL'] ? { anthropicApiUrl: process.env['ATLAS_ANTHROPIC_BASE_URL'] } : {}) });

let factory: ModelFactory = realModel;

/** Tests swap in a scripted model; null restores the real one. */
export function setChatModelFactoryForTests(f: ModelFactory | null): void {
    factory = f ?? realModel;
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
