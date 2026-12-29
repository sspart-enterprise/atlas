// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../test-setup.js';
import { defaultHandlers } from '../test-utils/mock-handlers.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeOrgSettings } from '../test-utils/factories.js';
import { AddPrLinkDialog } from './AddPrLinkDialog.js';

describe('AddPrLinkDialog', () => {
    it('does not render its body when open=false', () => {
        server.use(...defaultHandlers);
        renderWithProviders(
            <AddPrLinkDialog open={false} onClose={vi.fn()} issueType="task" issueId="S1" />
        );
        expect(screen.queryByLabelText('Pull request URL')).not.toBeInTheDocument();
    });

    it('shows the URL field and Add/Cancel buttons when open', () => {
        server.use(...defaultHandlers);
        renderWithProviders(
            <AddPrLinkDialog open onClose={vi.fn()} issueType="task" issueId="S1" />
        );
        expect(screen.getByLabelText('Pull request URL')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Add link/i })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument();
    });

    it('rejects a URL on no configured git host with an inline error and does NOT hit the API', () => {
        const calls: string[] = [];
        server.use(
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', () => {
                calls.push('hit');
                return HttpResponse.json({ id: 1 });
            })
        );
        renderWithProviders(
            <AddPrLinkDialog open onClose={vi.fn()} issueType="task" issueId="S1" />
        );
        const input = screen.getByLabelText('Pull request URL');
        fireEvent.change(input, {
            target: { value: 'https://example.org/foo/bar/pull-requests/1' },
        });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        expect(screen.getByText(/Enter a pull request URL/i)).toBeInTheDocument();
        expect(calls).toEqual([]);
    });

    it('submits a valid URL, calls onClose on success', async () => {
        const onClose = vi.fn();
        let body: { url?: string; link_kind?: string } = {};
        server.use(
            ...defaultHandlers,
            http.post(
                'http://localhost:3000/api/issues/task/S1/external-links',
                async ({ request }) => {
                    body = (await request.json()) as typeof body;
                    return HttpResponse.json({
                        id: 7,
                        item_id: 'S1',
                        link_kind: 'pull_request',
                        url: body.url ?? '',
                        title: null,
                        external_ref: '42',
                        created_at: '2026-06-30T00:00:00Z',
                        created_by_run_id: null,
                    });
                }
            )
        );
        renderWithProviders(
            <AddPrLinkDialog open onClose={onClose} issueType="task" issueId="S1" />
        );
        fireEvent.change(screen.getByLabelText('Pull request URL'), {
            target: { value: 'https://github.com/foo/bar/pull/42' },
        });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(body.url).toBe('https://github.com/foo/bar/pull/42');
        expect(body.link_kind).toBe('pull_request');
    });

    it('Enter key in the URL field also submits', async () => {
        const onClose = vi.fn();
        server.use(
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', () =>
                HttpResponse.json({
                    id: 9,
                    item_id: 'S1',
                    link_kind: 'pull_request',
                    url: 'https://github.com/foo/bar/pull/9',
                    title: null,
                    external_ref: '9',
                    created_at: '2026-06-30T00:00:00Z',
                    created_by_run_id: null,
                })
            )
        );
        renderWithProviders(
            <AddPrLinkDialog open onClose={onClose} issueType="task" issueId="S1" />
        );
        const input = screen.getByLabelText('Pull request URL');
        fireEvent.change(input, { target: { value: 'https://github.com/foo/bar/pull/9' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('Cancel calls onClose without hitting the API', () => {
        const onClose = vi.fn();
        const calls: string[] = [];
        server.use(
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', () => {
                calls.push('hit');
                return HttpResponse.json({});
            })
        );
        renderWithProviders(
            <AddPrLinkDialog open onClose={onClose} issueType="task" issueId="S1" />
        );
        fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
        expect(onClose).toHaveBeenCalled();
        expect(calls).toEqual([]);
    });

    it('error is cleared when the URL input changes after a validation error', () => {
        server.use(...defaultHandlers);
        renderWithProviders(
            <AddPrLinkDialog open onClose={vi.fn()} issueType="task" issueId="S1" />
        );
        const input = screen.getByLabelText('Pull request URL');
        // Trigger a validation error first
        fireEvent.change(input, { target: { value: 'not-a-valid-url' } });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        expect(screen.getByText(/Enter a pull request URL/i)).toBeInTheDocument();
        // Now change the input — error should clear
        fireEvent.change(input, { target: { value: 'https://github.com/owner/repo/pull/1' } });
        // Error text should be gone (helper text reverts to ' ')
        expect(screen.queryByText(/Enter a pull request URL/i)).not.toBeInTheDocument();
    });

    it('API error from the server is shown inline', async () => {
        server.use(
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', () =>
                HttpResponse.json({ message: 'Duplicate PR link' }, { status: 422 })
            )
        );
        renderWithProviders(
            <AddPrLinkDialog open onClose={vi.fn()} issueType="task" issueId="S1" />
        );
        fireEvent.change(screen.getByLabelText('Pull request URL'), {
            target: { value: 'https://github.com/foo/bar/pull/42' },
        });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        await waitFor(() => expect(screen.getByText(/422/i)).toBeInTheDocument());
    });

    it('on a GHES host, accepts that host’s PR URLs and names the host in the error', async () => {
        const onClose = vi.fn();
        const posted: string[] = [];
        server.use(
            http.get('http://localhost:3000/api/settings', () =>
                HttpResponse.json(makeOrgSettings({ github_host: 'ghe.example.com' }))
            ),
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', async ({ request }) => {
                posted.push(((await request.json()) as { url: string }).url);
                return HttpResponse.json({ id: 1 });
            })
        );
        renderWithProviders(
            <AddPrLinkDialog open onClose={onClose} issueType="task" issueId="S1" />
        );
        const input = screen.getByLabelText('Pull request URL');
        await waitFor(() =>
            expect(input).toHaveAttribute('placeholder', 'https://ghe.example.com/owner/repo/pull/123')
        );
        fireEvent.change(input, { target: { value: 'https://github.com/o/r/pull/1' } });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        expect(
            screen.getByText('Enter a pull request URL — https://ghe.example.com/<owner>/<repo>/pull/<number> or https://gitlab.com/<group>/<project>/-/merge_requests/<number> or https://bitbucket.org/<workspace>/<repo>/pull-requests/<number>')
        ).toBeInTheDocument();
        fireEvent.change(input, { target: { value: 'https://ghe.example.com/o/r/pull/1' } });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(posted).toEqual(['https://ghe.example.com/o/r/pull/1']);
    });

    it('accepts a GitLab MR URL on the configured host and refuses one on another host', async () => {
        const posted: string[] = [];
        const onClose = vi.fn();
        server.use(
            http.get('http://localhost:3000/api/settings', () =>
                HttpResponse.json(makeOrgSettings({ gitlab_host: 'gitlab.example.com' }))
            ),
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', async ({ request }) => {
                posted.push(((await request.json()) as { url: string }).url);
                return HttpResponse.json({ id: 1 });
            })
        );
        renderWithProviders(
            <AddPrLinkDialog open onClose={onClose} issueType="task" issueId="S1" />
        );
        expect(
            screen.getByText('Attach a pull request or merge request from a configured git host.')
        ).toBeInTheDocument();
        const input = screen.getByLabelText('Pull request URL');
        const add = () => fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        fireEvent.change(input, { target: { value: 'https://gitlab.com/grp/proj/-/merge_requests/3' } });
        await waitFor(() => {
            add();
            expect(screen.getByText(/https:\/\/gitlab\.example\.com\/<group>/)).toBeInTheDocument();
        });
        expect(posted).toEqual([]);
        fireEvent.change(input, { target: { value: 'https://gitlab.example.com/grp/sub/proj/-/merge_requests/3' } });
        add();
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(posted).toEqual(['https://gitlab.example.com/grp/sub/proj/-/merge_requests/3']);
    });

    it('before settings answer, the error names no empty GitLab host', () => {
        server.use(
            http.get('http://localhost:3000/api/settings', () => new Promise<Response>(() => {})),
            ...defaultHandlers
        );
        renderWithProviders(<AddPrLinkDialog open onClose={vi.fn()} issueType="task" issueId="S1" />);
        fireEvent.change(screen.getByLabelText('Pull request URL'), { target: { value: 'nope' } });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        expect(
            screen.getByText(
                'Enter a pull request URL — https://github.com/<owner>/<repo>/pull/<number> or https://bitbucket.org/<workspace>/<repo>/pull-requests/<number>'
            )
        ).toBeInTheDocument();
    });

    // W6b Task 6 (11db5cad): Bitbucket Cloud PRs are accepted everywhere; the Data Center
    // shape is only offered (and only accepted) once ATLAS_BITBUCKET_DC_HOST is set.
    it('accepts a Bitbucket Cloud PR URL and offers no Data Center shape without a DC host', async () => {
        const onClose = vi.fn();
        const posted: string[] = [];
        server.use(
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', async ({ request }) => {
                posted.push(((await request.json()) as { url: string }).url);
                return HttpResponse.json({ id: 1 });
            })
        );
        renderWithProviders(<AddPrLinkDialog open onClose={onClose} issueType="task" issueId="S1" />);
        const input = screen.getByLabelText('Pull request URL');
        fireEvent.change(input, {
            target: { value: 'https://bitbucket.example.com/projects/ABC/repos/r/pull-requests/2' },
        });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        expect(screen.getByText(/Enter a pull request URL/)).not.toHaveTextContent('/projects/<KEY>');
        expect(posted).toEqual([]);
        fireEvent.change(input, { target: { value: 'https://bitbucket.org/ws/repo/pull-requests/5' } });
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(posted).toEqual(['https://bitbucket.org/ws/repo/pull-requests/5']);
    });

    it('with a Data Center host, names its shape in the error and accepts its PR URLs', async () => {
        const onClose = vi.fn();
        const posted: string[] = [];
        server.use(
            http.get('http://localhost:3000/api/settings', () =>
                HttpResponse.json(makeOrgSettings({ bitbucket_dc_host: 'bitbucket.example.com' }))
            ),
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', async ({ request }) => {
                posted.push(((await request.json()) as { url: string }).url);
                return HttpResponse.json({ id: 1 });
            })
        );
        renderWithProviders(<AddPrLinkDialog open onClose={onClose} issueType="task" issueId="S1" />);
        const input = screen.getByLabelText('Pull request URL');
        const add = () => fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        fireEvent.change(input, { target: { value: 'nope' } });
        await waitFor(() => {
            add();
            expect(
                screen.getByText(
                    /or https:\/\/bitbucket\.example\.com\/projects\/<KEY>\/repos\/<repo>\/pull-requests\/<number>$/
                )
            ).toBeInTheDocument();
        });
        fireEvent.change(input, {
            target: { value: 'https://bitbucket.example.com/projects/ABC/repos/r/pull-requests/2' },
        });
        add();
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(posted).toEqual(['https://bitbucket.example.com/projects/ABC/repos/r/pull-requests/2']);
    });

    it('X button calls onClose', () => {
        const onClose = vi.fn();
        server.use(...defaultHandlers);
        renderWithProviders(
            <AddPrLinkDialog open onClose={onClose} issueType="task" issueId="S1" />
        );
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(onClose).toHaveBeenCalled();
    });

    it('shows "Adding…" and disables the Add button while mutation is in-flight (isPending branch)', async () => {
        // Use a delayed response to inspect isPending state
        let resolveRequest!: () => void;
        const requestStarted = new Promise<void>((r) => {
            resolveRequest = r;
        });
        server.use(
            ...defaultHandlers,
            http.post('http://localhost:3000/api/issues/task/S1/external-links', async () => {
                resolveRequest();
                // Never resolve — keeps isPending=true
                await new Promise(() => {
                    /* hang */
                });
                return HttpResponse.json({});
            })
        );
        renderWithProviders(
            <AddPrLinkDialog open onClose={vi.fn()} issueType="task" issueId="S1" />
        );
        fireEvent.change(screen.getByLabelText('Pull request URL'), {
            target: { value: 'https://github.com/owner/repo/pull/1' },
        });
        // Click Add — mutation starts
        fireEvent.click(screen.getByRole('button', { name: /Add link/i }));
        // Wait for request to start
        await requestStarted;
        // The button now shows "Adding…" (isPending=true branch)
        await waitFor(() => expect(screen.getByRole('button', { name: /Adding/i })).toBeDisabled());
    });
});
