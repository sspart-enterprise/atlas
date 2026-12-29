// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import type { IAssistantSettings } from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { AdminAssistant } from './AdminAssistant.js';

const BASE = 'http://localhost:3000/api';

const saved: IAssistantSettings = {
    configured: true,
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    daily_token_limit: 5000,
};

function renderPage(settings: IAssistantSettings = saved, role: 'admin' | 'member' = 'admin') {
    const sent: unknown[] = [];
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role: role }))),
        http.get(`${BASE}/admin/assistant`, () => HttpResponse.json(settings)),
        http.put(`${BASE}/admin/assistant`, async ({ request }) => {
            const body = (await request.json()) as IAssistantSettings;
            sent.push(body);
            return HttpResponse.json({ ...settings, ...body, configured: true });
        })
    );
    renderWithProviders(
        <>
            <AdminAssistant />
            <SspartToaster />
        </>,
        { initialEntries: ['/admin/assistant'] }
    );
    return sent;
}

const save = () => screen.getByRole('button', { name: 'Save' });
const keyField = () => screen.getByLabelText(/API key/);

async function pickProvider(name: RegExp) {
    await userEvent.click(screen.getByRole('combobox', { name: /Provider/ }));
    await userEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name }));
}

describe('AdminAssistant', () => {
    it('shows NotFound to a member', async () => {
        renderPage(saved, 'member');
        expect(await screen.findByText('Page not found')).toBeInTheDocument();
    });

    it('loads the saved settings with a stored-key placeholder', async () => {
        renderPage();
        expect(await screen.findByLabelText(/^Model/)).toHaveValue('claude-sonnet-5-5');
        expect(keyField()).toHaveValue('');
        expect(keyField()).toHaveAttribute('placeholder', 'Stored. Type to replace.');
        expect(keyField()).not.toBeRequired();
        expect(screen.getByText('Stored encrypted. It is never shown again.')).toBeInTheDocument();
        expect(screen.getByLabelText(/Daily tokens/)).toHaveValue(5000);
        expect(save()).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Test' })).toBeEnabled();
    });

    it('requires a key on first setup, saves it, toasts and clears the field', async () => {
        const sent = renderPage({ ...saved, configured: false, daily_token_limit: null });
        const key = await screen.findByLabelText(/API key/);
        expect(key).toBeRequired();
        expect(key).toHaveAttribute('placeholder', '');
        expect(screen.getByLabelText(/Daily tokens/)).toHaveValue(null);
        expect(screen.queryByRole('button', { name: 'Test' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Turn off' })).not.toBeInTheDocument();
        await userEvent.type(screen.getByLabelText(/^Model/), 'x');
        expect(save()).toBeDisabled();
        await userEvent.type(key, ' sk-1 ');
        expect(save()).toBeEnabled();
        await userEvent.click(save());
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]).toEqual({
            provider: 'anthropic',
            model: 'claude-sonnet-5-5x',
            daily_token_limit: null,
            api_key: 'sk-1',
        });
        expect(await screen.findByText('AI Assistant saved')).toBeInTheDocument();
        await waitFor(() => expect(screen.getByLabelText(/API key/)).toHaveValue(''));
    });

    it('switching to OpenAI swaps the default model and needs a new key', async () => {
        const sent = renderPage();
        await screen.findByLabelText(/^Model/);
        await pickProvider(/OpenAI/);
        expect(screen.getByLabelText(/^Model/)).toHaveValue('gpt-5');
        expect(keyField()).toBeRequired();
        expect(keyField()).toHaveAttribute('placeholder', '');
        expect(screen.getByText('A new provider needs its own key.')).toBeInTheDocument();
        expect(screen.getByText('Save first to test these settings.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Test' })).toBeDisabled();
        expect(save()).toBeDisabled();
        await userEvent.type(keyField(), 'sk-open');
        await userEvent.click(save());
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]).toMatchObject({ provider: 'openai', model: 'gpt-5', api_key: 'sk-open' });
    });

    it('keeps a custom model when the provider changes', async () => {
        renderPage({ ...saved, model: 'my-model' });
        await screen.findByLabelText(/^Model/);
        await pickProvider(/OpenAI/);
        expect(screen.getByLabelText(/^Model/)).toHaveValue('my-model');
    });

    it('Ollama hides the key field and saves without api_key', async () => {
        const sent = renderPage();
        await screen.findByLabelText(/^Model/);
        await userEvent.type(keyField(), 'typed-before');
        await pickProvider(/Ollama/);
        expect(screen.queryByLabelText(/API key/)).not.toBeInTheDocument();
        expect(screen.getByLabelText(/^Model/)).toHaveValue('gpt-oss:20b-cloud');
        expect(screen.getByText(/An Ollama model with tool support/)).toBeInTheDocument();
        await userEvent.click(save());
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]).toEqual({
            provider: 'ollama',
            model: 'gpt-oss:20b-cloud',
            daily_token_limit: 5000,
        });
    });

    it('validates the daily token limit: blank is null, invalid blocks Save, a number is sent', async () => {
        const sent = renderPage();
        const limit = await screen.findByLabelText(/Daily tokens/);
        await userEvent.clear(limit);
        expect(limit).not.toHaveAttribute('aria-invalid', 'true');
        await userEvent.click(save());
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]).toMatchObject({ daily_token_limit: null });

        await userEvent.type(limit, '-3');
        expect(limit).toHaveAttribute('aria-invalid', 'true');
        expect(save()).toBeDisabled();
        await userEvent.clear(limit);
        await userEvent.type(limit, '1.5');
        expect(limit).toHaveAttribute('aria-invalid', 'true');
        expect(save()).toBeDisabled();
        await userEvent.clear(limit);
        await userEvent.type(limit, '200');
        expect(save()).toBeEnabled();
        await userEvent.click(save());
        await waitFor(() => expect(sent).toHaveLength(2));
        expect(sent[1]).toMatchObject({ daily_token_limit: 200 });
    });

    it('shows a save error', async () => {
        renderPage();
        server.use(
            http.put(`${BASE}/admin/assistant`, () =>
                HttpResponse.json({ error: 'Bad key' }, { status: 400 })
            )
        );
        await userEvent.type(await screen.findByLabelText(/API key/), 'nope');
        await userEvent.click(save());
        expect(await screen.findByText('Bad key')).toBeInTheDocument();
    });

    it('Test reports success and failure', async () => {
        let ok = true;
        server.use(
            http.post(`${BASE}/admin/assistant/test`, async () => {
                await delay(50);
                return HttpResponse.json({ ok, message: ok ? 'It works' : 'Wrong key' });
            })
        );
        renderPage();
        await userEvent.click(await screen.findByRole('button', { name: 'Test' }));
        expect(await screen.findByRole('button', { name: 'Testing…' })).toBeDisabled();
        expect(await screen.findByText('It works')).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveClass('MuiAlert-colorSuccess');
        ok = false;
        await userEvent.click(screen.getByRole('button', { name: 'Test' }));
        expect(await screen.findByText('Wrong key')).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveClass('MuiAlert-colorError');
    });

    it('Turn off calls DELETE and toasts', async () => {
        let deleted = 0;
        server.use(
            http.delete(`${BASE}/admin/assistant`, () => {
                deleted++;
                return new HttpResponse(null, { status: 204 });
            })
        );
        renderPage();
        await userEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
        await waitFor(() => expect(deleted).toBe(1));
        expect(await screen.findByText('The assistant is off')).toBeInTheDocument();
    });
});
