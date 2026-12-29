// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type {
    IAssistantSettings,
    IChatApproval,
    IChatConversation,
    IChatConversationDetail,
    IChatMessage,
    SSEEvent,
} from '@atlas/shared';
import { SspartToaster } from '@sspart/ui/feedback';
import { server } from '../test-setup.js';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { makeUser } from '../test-utils/factories.js';
import { Chat } from './Chat.js';

const BASE = 'http://localhost:3000/api';

function push(e: SSEEvent) {
    (window as Window & { __pushSse?: (e: object) => void }).__pushSse?.(e);
}

const on: IAssistantSettings = {
    configured: true,
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    daily_token_limit: null,
};

const conv = (over: Partial<IChatConversation>): IChatConversation => ({
    id: 'c1',
    title: 'Web chat',
    source: 'web',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    ...over,
});

const msg = (over: Partial<IChatMessage>): IChatMessage => ({
    id: 1,
    conversation_id: 'c1',
    role: 'user',
    content: 'hi',
    tool_calls: null,
    tool_name: null,
    created_at: '2026-01-01T00:00:00.000Z',
    ...over,
});

const approval = (over: Partial<IChatApproval>): IChatApproval => ({
    id: 'a1',
    conversation_id: 'c1',
    tool_name: 'run_script',
    args: { command: 'npm test' },
    status: 'pending',
    result: null,
    created_at: '2026-01-01T00:00:03.000Z',
    ...over,
});

const detail = (c: IChatConversation, over: Partial<IChatConversationDetail> = {}) => ({
    ...c,
    messages: [],
    approvals: [],
    ...over,
});

interface Setup {
    settings?: IAssistantSettings;
    role?: 'admin' | 'member';
    list?: IChatConversation[];
    details?: Record<string, IChatConversationDetail>;
}

function renderChat({ settings = on, role = 'admin', list = [], details = {} }: Setup = {}) {
    server.use(
        http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role: role }))),
        http.get(`${BASE}/admin/assistant`, () => HttpResponse.json(settings)),
        http.get(`${BASE}/chat/conversations`, () => HttpResponse.json(list)),
        http.get(`${BASE}/chat/conversations/:id`, ({ params }) =>
            HttpResponse.json(details[String(params['id'])])
        )
    );
    return renderWithProviders(
        <>
            <Chat />
            <SspartToaster />
        </>,
        { initialEntries: ['/chat'] }
    );
}

const composer = () => screen.getByRole('textbox', { name: 'Message' });
const sendBtn = () => screen.getByRole('button', { name: 'Send' });

describe('Chat — empty states', () => {
    it('admin without a provider gets a link to set it up', async () => {
        renderChat({ settings: { ...on, configured: false } });
        expect(await screen.findByText('The assistant is not set up yet')).toBeInTheDocument();
        expect(screen.getByText(/Add an Anthropic or OpenAI API key/)).toBeInTheDocument();
        expect(await screen.findByRole('link', { name: 'Set up the assistant' })).toHaveAttribute(
            'href',
            '/admin/assistant'
        );
        expect(screen.getByRole('button', { name: 'New chat' })).toBeDisabled();
    });

    it('a member without a provider gets no link', async () => {
        renderChat({ settings: { ...on, configured: false }, role: 'member' });
        expect(await screen.findByText(/An org admin has to add/)).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Set up the assistant' })).not.toBeInTheDocument();
    });

    it('no chats: New chat creates one and opens it', async () => {
        const created = conv({ id: 'new', title: 'Fresh' });
        let list: IChatConversation[] = [];
        renderChat({ details: { new: detail(created) } });
        server.use(
            http.get(`${BASE}/chat/conversations`, () => HttpResponse.json(list)),
            http.post(`${BASE}/chat/conversations`, () => {
                list = [created];
                return HttpResponse.json(created, { status: 201 });
            })
        );
        expect(await screen.findByText('No chats yet')).toBeInTheDocument();
        const buttons = await screen.findAllByRole('button', { name: 'New chat' });
        await waitFor(() => expect(buttons[0]).toBeEnabled());
        await userEvent.click(buttons[buttons.length - 1] as HTMLElement);
        expect(await screen.findByText(/Ask for something in Atlas/)).toBeInTheDocument();
        const chats = screen.getByRole('list', { name: 'Chats' });
        expect(within(chats).getByRole('button', { name: /^Fresh/ })).toHaveAttribute('aria-current', 'true');
    });

    it('toasts when a chat cannot be started', async () => {
        renderChat();
        server.use(
            http.post(`${BASE}/chat/conversations`, () =>
                HttpResponse.json({ error: 'Nope' }, { status: 500 })
            )
        );
        await screen.findByText('No chats yet');
        const header = screen.getAllByRole('button', { name: 'New chat' })[0] as HTMLElement;
        await waitFor(() => expect(header).toBeEnabled());
        await userEvent.click(header);
        expect(await screen.findByText('Could not start a chat')).toBeInTheDocument();
    });
});

describe('Chat — conversation list', () => {
    it('labels Telegram chats, switches threads, and deletes web chats only', async () => {
        const c1 = conv({});
        const c2 = conv({ id: 'c2', title: 'Telegram chat', source: 'telegram' });
        const c3 = conv({ id: 'c3', title: 'Other chat' });
        const deleted: string[] = [];
        renderChat({
            list: [c1, c2, c3],
            details: {
                c1: detail(c1, { messages: [msg({ content: 'first thread' })] }),
                c2: detail(c2, { messages: [msg({ content: 'telegram thread' })] }),
                c3: detail(c3, { messages: [msg({ content: 'third thread' })] }),
            },
        });
        server.use(
            http.delete(`${BASE}/chat/conversations/:id`, ({ params }) => {
                deleted.push(String(params['id']));
                return new HttpResponse(null, { status: 204 });
            })
        );
        const chats = await screen.findByRole('list', { name: 'Chats' });
        expect(await within(chats).findByText('Telegram')).toBeInTheDocument();
        expect(within(chats).getAllByText(new Date(c1.updated_at).toLocaleDateString())).toHaveLength(2);
        expect(screen.queryByRole('button', { name: 'Delete Telegram chat' })).not.toBeInTheDocument();
        expect(await screen.findByText('first thread')).toBeInTheDocument();

        await userEvent.click(within(chats).getByText('Telegram chat'));
        expect(await screen.findByText('telegram thread')).toBeInTheDocument();

        await userEvent.click(within(chats).getByText('Other chat'));
        expect(await screen.findByText('third thread')).toBeInTheDocument();
        // Deleting asks first; Cancel deletes nothing.
        await userEvent.click(screen.getByRole('button', { name: 'Delete Web chat' }));
        const confirm = await screen.findByRole('dialog', { name: 'Delete this chat?' });
        await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(deleted).toEqual([]);
        // Deleting a chat that is not open keeps the open one.
        await userEvent.click(screen.getByRole('button', { name: 'Delete Web chat' }));
        await userEvent.click(await screen.findByRole('button', { name: 'Delete chat' }));
        await waitFor(() => expect(deleted).toEqual(['c1']));
        expect(screen.getByText('third thread')).toBeInTheDocument();
        // Deleting the open one falls back to the first chat.
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        await userEvent.click(screen.getByRole('button', { name: 'Delete Other chat' }));
        await userEvent.click(await screen.findByRole('button', { name: 'Delete chat' }));
        await waitFor(() => expect(deleted).toEqual(['c1', 'c3']));
        expect(await screen.findByText('first thread')).toBeInTheDocument();
    });
});

describe('Chat — thread', () => {
    const c1 = conv({});

    it('renders messages, tool chips, approvals in order and hides tool rows', async () => {
        renderChat({
            list: [c1],
            details: {
                c1: detail(c1, {
                    messages: [
                        msg({ id: 1, content: 'Do **it**' }),
                        msg({
                            id: 2,
                            role: 'assistant',
                            content: '',
                            tool_calls: [{ id: 't1', name: 'create_task' }],
                            created_at: '2026-01-01T00:00:01.000Z',
                        }),
                        msg({
                            id: 3,
                            role: 'tool',
                            content: 'TOOL RESULT',
                            tool_name: 'create_task',
                            created_at: '2026-01-01T00:00:02.000Z',
                        }),
                        msg({
                            id: 4,
                            role: 'assistant',
                            content: 'All **done**',
                            created_at: '2026-01-01T00:00:05.000Z',
                        }),
                    ],
                    approvals: [
                        approval({}),
                        approval({
                            id: 'a2',
                            tool_name: 'delete_task',
                            args: { id: 'T-1' },
                            status: 'done',
                            result: 'deleted T-1',
                            created_at: '2026-01-01T00:00:05.000Z',
                        }),
                        approval({
                            id: 'a3',
                            args: {},
                            status: 'failed',
                            created_at: '2026-01-01T00:00:00.500Z',
                        }),
                    ],
                }),
            },
        });
        // A user message is plain text; an assistant one is markdown.
        expect(await screen.findByText('Do **it**')).toBeInTheDocument();
        expect(screen.getByText('done', { selector: 'strong' })).toBeInTheDocument();
        expect(screen.getByText('create_task')).toBeInTheDocument();
        expect(screen.queryByText('TOOL RESULT')).not.toBeInTheDocument();

        expect(screen.getAllByText('Run a script on your runner')).toHaveLength(2);
        expect(screen.getByText('npm test')).toBeInTheDocument();
        expect(screen.getByText('Waiting for you')).toBeInTheDocument();
        expect(screen.getByText('Allow delete_task')).toBeInTheDocument();
        expect(screen.getByText(/"id": "T-1"/)).toBeInTheDocument();
        expect(screen.getByText('Done')).toBeInTheDocument();
        expect(screen.getByText('deleted T-1')).toBeInTheDocument();
        expect(screen.getByText('Failed')).toBeInTheDocument();
        // Only the pending card has buttons.
        expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);

        // Approvals sort among messages by time: the pending card comes before the reply.
        const pending = screen.getByText('npm test');
        const reply = screen.getByText('done', { selector: 'strong' });
        expect(pending.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('Approve and Reject post the decision; a failure toasts', async () => {
        const decisions: unknown[] = [];
        renderChat({ list: [c1], details: { c1: detail(c1, { approvals: [approval({})] }) } });
        server.use(
            http.post(`${BASE}/chat/approvals/:id`, async ({ params, request }) => {
                decisions.push({ id: params['id'], ...((await request.json()) as object) });
                return HttpResponse.json(approval({ status: 'approved' }));
            })
        );
        await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));
        await waitFor(() => expect(decisions).toEqual([{ id: 'a1', decision: 'approve' }]));
        await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
        await waitFor(() => expect(decisions).toHaveLength(2));
        expect(decisions[1]).toEqual({ id: 'a1', decision: 'reject' });

        server.use(
            http.post(`${BASE}/chat/approvals/:id`, () =>
                HttpResponse.json({ error: 'Too late' }, { status: 409 })
            )
        );
        await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
        expect(await screen.findByText('Could not record that')).toBeInTheDocument();

        // The card follows the SSE status update.
        act(() =>
            push({
                type: 'chat_approval',
                conversationId: 'c1',
                chatApproval: approval({ status: 'approved' }),
            })
        );
        expect(await screen.findByText('Approved, running')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
        act(() =>
            push({
                type: 'chat_approval',
                conversationId: 'c1',
                chatApproval: approval({ status: 'rejected' }),
            })
        );
        expect(await screen.findByText('Rejected')).toBeInTheDocument();
    });

    it('shows streamed text, then the stored reply replaces it', async () => {
        renderChat({ list: [c1], details: { c1: detail(c1, { messages: [msg({})] }) } });
        await screen.findByText('hi');
        act(() => push({ type: 'chat_delta', conversationId: 'c1', chatDelta: 'Typing a rep' }));
        expect(await screen.findByText('Typing a rep')).toBeInTheDocument();
        act(() =>
            push({
                type: 'chat_message',
                conversationId: 'c1',
                chatMessage: msg({
                    id: 2,
                    role: 'assistant',
                    content: 'Typing a reply',
                    created_at: '2026-01-01T00:00:09.000Z',
                }),
            })
        );
        expect(await screen.findByText('Typing a reply')).toBeInTheDocument();
        expect(screen.queryByText('Typing a rep')).not.toBeInTheDocument();
    });

    it('composer: Enter sends, Shift+Enter does not, spinner until a reply without tool calls', async () => {
        const sent: unknown[] = [];
        renderChat({ list: [c1], details: { c1: detail(c1) } });
        server.use(
            http.post(`${BASE}/chat/conversations/:id/messages`, async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json({ ok: true }, { status: 202 });
            })
        );
        await screen.findByText(/Ask for something in Atlas/);
        expect(sendBtn()).toBeDisabled();
        // Enter on an empty box sends nothing.
        await userEvent.type(composer(), '{Enter}');
        await userEvent.type(composer(), 'line one{Shift>}{Enter}{/Shift}line two');
        expect(sent).toHaveLength(0);
        expect(composer()).toHaveValue('line one\nline two');
        expect(sendBtn()).toBeEnabled();
        await userEvent.type(composer(), '{Enter}');
        await waitFor(() => expect(sent).toEqual([{ content: 'line one\nline two' }]));
        await waitFor(() => expect(composer()).toHaveValue(''));
        expect(screen.getByRole('status', { name: 'Assistant is thinking' })).toBeInTheDocument();

        // While waiting, nothing more goes out.
        await userEvent.type(composer(), 'again');
        expect(sendBtn()).toBeDisabled();
        await userEvent.type(composer(), '{Enter}');
        expect(sent).toHaveLength(1);

        // Streaming text replaces the spinner while it lasts.
        act(() => push({ type: 'chat_delta', conversationId: 'c1', chatDelta: 'Looking' }));
        expect(await screen.findByText('Looking')).toBeInTheDocument();
        expect(screen.queryByRole('status', { name: 'Assistant is thinking' })).not.toBeInTheDocument();

        // A tool-calling assistant message is mid-turn: still waiting.
        act(() =>
            push({
                type: 'chat_message',
                conversationId: 'c1',
                chatMessage: msg({
                    id: 10,
                    role: 'assistant',
                    content: '',
                    tool_calls: [{ id: 't', name: 'list_queue' }],
                    created_at: '2026-01-01T00:01:00.000Z',
                }),
            })
        );
        expect(await screen.findByText('list_queue')).toBeInTheDocument();
        expect(screen.getByRole('status', { name: 'Assistant is thinking' })).toBeInTheDocument();
        expect(sendBtn()).toBeDisabled();

        act(() =>
            push({
                type: 'chat_message',
                conversationId: 'c1',
                chatMessage: msg({
                    id: 11,
                    role: 'assistant',
                    content: 'Nothing queued',
                    created_at: '2026-01-01T00:01:01.000Z',
                }),
            })
        );
        expect(await screen.findByText('Nothing queued')).toBeInTheDocument();
        await waitFor(() =>
            expect(
                screen.queryByRole('status', { name: 'Assistant is thinking' })
            ).not.toBeInTheDocument()
        );
        expect(sendBtn()).toBeEnabled();
    });

    it('a failed send shows the error and lets you retry', async () => {
        renderChat({ list: [c1], details: { c1: detail(c1) } });
        server.use(
            http.post(`${BASE}/chat/conversations/:id/messages`, () =>
                HttpResponse.json({ error: 'Over your daily limit' }, { status: 429 })
            )
        );
        await screen.findByText(/Ask for something in Atlas/);
        await userEvent.type(composer(), 'hello');
        await userEvent.click(sendBtn());
        expect(await screen.findByText('Over your daily limit')).toBeInTheDocument();
        expect(composer()).toHaveValue('hello');
        expect(sendBtn()).toBeEnabled();
    });
});

describe('Chat — files (ADR 0052)', () => {
    const c1 = conv({ id: 'c1', title: 'Web chat' });

    it('attaches files, shows them as chips, sends their ids and clears them', async () => {
        const sent: unknown[] = [];
        renderChat({ list: [c1], details: { c1: detail(c1) } });
        let n = 0;
        server.use(
            http.post(`${BASE}/chat/conversations/:id/attachments`, () => {
                n += 1;
                return n === 3
                    ? HttpResponse.json({ error: 'Files can be at most 10 MB' }, { status: 400 })
                    : HttpResponse.json({ id: `f${n}`, filename: n === 1 ? 'shot.png' : 'build.log', mime_type: 'image/png', size: 3 }, { status: 201 });
            }),
            http.post(`${BASE}/chat/conversations/:id/messages`, async ({ request }) => {
                sent.push(await request.json());
                return HttpResponse.json({ ok: true }, { status: 202 });
            })
        );
        await screen.findByText(/Ask for something in Atlas/);
        await userEvent.upload(screen.getByLabelText('Attach files'), new File(['png'], 'shot.png', { type: 'image/png' }));
        expect(await screen.findByText('shot.png')).toBeInTheDocument();
        // Pasting an image attaches it too.
        const pasted = new File(['log'], 'build.log', { type: 'text/plain' });
        composer().focus();
        await userEvent.paste({ files: [pasted], items: [], types: ['Files'], getData: () => '' } as unknown as DataTransfer);
        expect(await screen.findByText('build.log')).toBeInTheDocument();
        // A refused upload toasts and attaches nothing.
        await userEvent.upload(screen.getByLabelText('Attach files'), new File(['x'], 'huge.log', { type: 'text/plain' }));
        expect(await screen.findByText('Could not attach huge.log')).toBeInTheDocument();
        // A chip can be dropped again.
        const chip = screen.getByText('build.log').closest('.MuiChip-root') as HTMLElement;
        await userEvent.click(within(chip).getByTestId('CancelIcon'));
        // With only files, Send sends a stand-in message.
        await userEvent.click(sendBtn());
        await waitFor(() => expect(sent).toEqual([{ content: 'See the attached file.', attachment_ids: ['f1'] }]));
        await waitFor(() => expect(screen.queryByText('shot.png')).not.toBeInTheDocument());
    });

    it('shows a message’s image inline and other files as download chips', async () => {
        const withFiles = msg({
            attachments: [
                { id: 'img', filename: 'shot.png', mime_type: 'image/png', size: 3 },
                { id: 'log', filename: 'build.log', mime_type: 'text/plain', size: 3 },
            ],
        });
        renderChat({ list: [c1], details: { c1: detail(c1, { messages: [withFiles] }) } });
        expect(await screen.findByRole('img', { name: 'shot.png' })).toHaveAttribute('src', '/api/chat/attachments/img');
        expect(screen.getByRole('link', { name: /build\.log/ })).toHaveAttribute('href', '/api/chat/attachments/log');
    });

    it('opens the chat named in ?c= and labels Slack chats', async () => {
        const slack = conv({ id: 's1', title: 'Slack', source: 'slack' });
        server.use(
            http.get(`${BASE}/auth/me`, () => HttpResponse.json(makeUser({ org_role: 'admin' }))),
            http.get(`${BASE}/admin/assistant`, () => HttpResponse.json(on)),
            http.get(`${BASE}/chat/conversations`, () => HttpResponse.json([c1, slack])),
            http.get(`${BASE}/chat/conversations/:id`, ({ params }) =>
                HttpResponse.json(params['id'] === 's1' ? detail(slack, { messages: [msg({ conversation_id: 's1', content: 'from slack' })] }) : detail(c1))
            )
        );
        renderWithProviders(<Chat />, { initialEntries: ['/chat?c=s1'] });
        expect(await screen.findByText('from slack')).toBeInTheDocument();
        expect(within(screen.getByRole('list', { name: 'Chats' })).getAllByText('Slack')).toHaveLength(2);
    });
});
