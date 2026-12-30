// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { IRunner } from '@atlas/shared';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { RunnerPicker } from './RunnerPicker.js';

const BASE = 'http://localhost:3000/api';

function runner(over: Partial<IRunner>): IRunner {
    return {
        id: 'r-1',
        user_id: 'u-1',
        user_display_name: 'Mia',
        labels: [],
        name: 'laptop',
        hostname: 'mia-mbp',
        os: 'darwin',
        version: '0.2.0',
        capabilities: { claude: true, copilot: false, ollama: false, codex: false, gemini: false, opencode: false, gh: true, glab: false, git: true, versions: {}, logged_in: { gh: true, glab: null, claude: null, codex: null, copilot: null, gemini: null, opencode: null }, simulated: false, arch: 'x64', tools: {}, env_keys: [], env_file: '', probed_at: '', git_identities: [] },
        workspace_path: '/w',
        max_parallel_jobs: 1,
        status: 'online',
        last_seen_at: null,
        revoked_at: null,
        created_at: '2026-10-28T09:00:00.000Z',
        live_jobs: [],
        ...over,
    };
}

function Harness({ onChange, requiredTools }: { onChange: (id: string) => void; requiredTools?: string[] }) {
    const [value, setValue] = useState('');
    return (
        <RunnerPicker
            {...(requiredTools ? { requiredTools } : {})}
            value={value}
            onChange={(id) => {
                onChange(id);
                setValue(id);
            }}
        />
    );
}

describe('RunnerPicker', () => {
    it('lists only online, unrevoked runners, picks the first and lets the user switch', async () => {
        server.use(
            http.get(`${BASE}/runners`, () =>
                HttpResponse.json([
                    runner({ id: 'r-off', name: 'old', status: 'offline' }),
                    runner({ id: 'r-rev', name: 'gone', revoked_at: '2026-10-01T00:00:00.000Z' }),
                    runner({ id: 'r-1', name: 'laptop' }),
                    runner({ id: 'r-2', name: 'desk', hostname: null }),
                ]),
            ),
        );
        const onChange = vi.fn();
        renderWithProviders(<Harness onChange={onChange} />);
        await waitFor(() => expect(onChange).toHaveBeenCalledWith('r-1'));
        await userEvent.click(await screen.findByRole('combobox', { name: 'Runner' }));
        expect(screen.getByRole('option', { name: 'laptop (mia-mbp)' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: /old|gone/ })).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('option', { name: 'desk' }));
        expect(onChange).toHaveBeenLastCalledWith('r-2');
    });

    it('says how to start a runner when none is online and clears the value', async () => {
        server.use(http.get(`${BASE}/runners`, () => HttpResponse.json([runner({ status: 'offline' })])));
        const onChange = vi.fn();
        renderWithProviders(<RunnerPicker value="r-stale" onChange={onChange} />);
        expect(await screen.findByText(/No runner online/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'add a runner' })).toHaveAttribute('href', '/runners');
        expect(onChange).toHaveBeenCalledWith('');
    });

    // W11 Task 10/11 and review M4.
    describe('required tools', () => {
        const caps = (tools: Record<string, string>) => ({ ...runner({}).capabilities!, tools });

        it('marks a runner without a required tool and names it in the helper', async () => {
            server.use(
                http.get(`${BASE}/runners`, () =>
                    HttpResponse.json([
                        runner({ id: 'r-1', name: 'laptop', hostname: null, capabilities: caps({ node: 'v22' }) }),
                        runner({ id: 'r-2', name: 'desk', hostname: null, capabilities: caps({ java: '', node: 'v22' }) }),
                    ]),
                ),
            );
            renderWithProviders(<Harness onChange={vi.fn()} requiredTools={['java']} />);
            expect(
                await screen.findByText('laptop lacks java: setup steps that need them will fail there.'),
            ).toBeInTheDocument();
            await userEvent.click(screen.getByRole('combobox', { name: 'Runner' }));
            // An empty version line still counts as present (M4).
            expect(screen.getByRole('option', { name: 'laptop (missing java)' })).toBeInTheDocument();
            expect(screen.getByRole('option', { name: 'desk' })).toBeInTheDocument();
            await userEvent.click(screen.getByRole('option', { name: 'desk' }));
            expect(
                await screen.findByText('The terminal runs on this machine, with its git, gh and CLI logins.'),
            ).toBeInTheDocument();
        });

        it('an inherited key like constructor counts as missing; no capabilities means every tool is missing', async () => {
            server.use(
                http.get(`${BASE}/runners`, () =>
                    HttpResponse.json([
                        runner({ id: 'r-1', name: 'laptop', hostname: null, capabilities: caps({}) }),
                        runner({ id: 'r-2', name: 'bare', hostname: null, capabilities: null }),
                    ]),
                ),
            );
            renderWithProviders(<Harness onChange={vi.fn()} requiredTools={['constructor', 'make']} />);
            expect(
                await screen.findByText('laptop lacks constructor, make: setup steps that need them will fail there.'),
            ).toBeInTheDocument();
            await userEvent.click(screen.getByRole('combobox', { name: 'Runner' }));
            expect(screen.getByRole('option', { name: 'bare (missing constructor, make)' })).toBeInTheDocument();
        });
    });
});
