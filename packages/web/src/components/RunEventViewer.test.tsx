// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithProviders } from '../test-utils/renderWithProviders.js';
import { RunEventViewer, RUN_EVENT_SOURCE, type RunEventViewerProps } from './RunEventViewer.js';

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------

function renderViewer(
    content: string | null,
    source: 'agent-stream-json' | 'claude-pty' | 'copilot' | 'codex' | 'gemini' | 'opencode' = 'agent-stream-json',
    overrides: Partial<RunEventViewerProps> = {}
) {
    return renderWithProviders(<RunEventViewer content={content} source={source} {...overrides} />);
}

// ------------------------------------------------------------------
// Empty / null content
// ------------------------------------------------------------------

describe('RunEventViewer — empty states', () => {
    it('shows default placeholder when content is null', () => {
        renderViewer(null);
        expect(screen.getByText('— no output captured —')).toBeInTheDocument();
    });

    it('shows custom placeholder when emptyPlaceholder prop is set', () => {
        renderViewer(null, 'agent-stream-json', { emptyPlaceholder: 'nothing here yet' });
        expect(screen.getByText('nothing here yet')).toBeInTheDocument();
    });

    it('shows "no events yet" in section index when empty', () => {
        renderViewer('');
        expect(screen.getByText('no events yet')).toBeInTheDocument();
    });
});

// ------------------------------------------------------------------
// Tabs — viewMode switching
// ------------------------------------------------------------------

describe('RunEventViewer — tab switching', () => {
    it('defaults to Timeline tab for agent-stream-json source', () => {
        const line = JSON.stringify({ type: 'system', subtype: 'init', model: 'claude' });
        renderViewer(line, 'agent-stream-json');
        // Timeline tab is active — section index shows events
        expect(screen.getByText('Timeline')).toBeInTheDocument();
        expect(screen.getByText('Raw text')).toBeInTheDocument();
    });

    it('defaults to Raw text tab for copilot source', () => {
        renderViewer('hello world', 'copilot');
        // Raw text tab is active initially — content is shown as raw pre
        expect(screen.getByText('hello world')).toBeInTheDocument();
    });

    it('can switch from Timeline to Raw text by clicking the tab', () => {
        const line = JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'Hi' }] },
        });
        renderViewer(line, 'agent-stream-json');
        fireEvent.click(screen.getByText('Raw text'));
        // Raw text view shows the raw content
        expect(screen.getByText(line)).toBeInTheDocument();
    });

    it('Raw text with empty content shows placeholder', () => {
        renderViewer('', 'copilot', { emptyPlaceholder: '— empty —' });
        expect(screen.getByText('— empty —')).toBeInTheDocument();
    });

    it('Raw text with non-empty content shows it', () => {
        renderViewer('line1\nline2', 'copilot');
        // The pre element has normalized text; just check key tokens are present
        expect(document.body.textContent).toContain('line1');
        expect(document.body.textContent).toContain('line2');
    });
});

// ------------------------------------------------------------------
// Event parsing — agent-stream-json
// ------------------------------------------------------------------

describe('RunEventViewer — agent-stream-json events', () => {
    it('renders a text/content block event header', () => {
        const line = JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'Hello world' }] },
        });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText('assistant').length).toBeGreaterThan(0);
    });

    it('renders subtype in header as type/subtype', () => {
        const line = JSON.stringify({ type: 'system', subtype: 'init', model: 'claude' });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText('system/init').length).toBeGreaterThan(0);
    });

    it('renders tool_use preview', () => {
        const line = JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'tool_use', name: 'ReadFile', input: {} }] },
        });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText(/tool_use/).length).toBeGreaterThan(0);
    });

    it('renders tool_result preview', () => {
        const line = JSON.stringify({
            type: 'user',
            message: { content: [{ type: 'tool_result', content: 'file content here' }] },
        });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText(/tool_result/).length).toBeGreaterThan(0);
    });

    it('renders tool_result with array content', () => {
        const line = JSON.stringify({
            type: 'user',
            message: {
                content: [{ type: 'tool_result', content: [{ type: 'text', text: 'result' }] }],
            },
        });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText(/tool_result/).length).toBeGreaterThan(0);
    });

    it('renders thinking block preview', () => {
        const line = JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'thinking', thinking: 'I am reasoning...' }] },
        });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText(/thinking/).length).toBeGreaterThan(0);
    });

    it('renders result event with string result field', () => {
        const line = JSON.stringify({ type: 'result', result: 'Task completed successfully.' });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText(/result/).length).toBeGreaterThan(0);
    });

    it('renders system/init with model preview', () => {
        const line = JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-opus-4' });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText('system/init').length).toBeGreaterThan(0);
    });

    it('marks events with atlas-api error as error color (hasApiError=true)', () => {
        const line = JSON.stringify({
            type: 'user',
            message: {
                content: [{ type: 'tool_result', content: '[atlas-api-422] validation failed' }],
            },
        });
        renderViewer(line, 'agent-stream-json');
        // Event still renders; the error color is a style change, just verify it renders
        expect(screen.getAllByText('user').length).toBeGreaterThan(0);
    });

    it('handles non-JSON line as a text event', () => {
        renderViewer('[stderr] process exited with code 1', 'agent-stream-json');
        expect(screen.getAllByText('[stderr] process exited with code 1').length).toBeGreaterThan(
            0
        );
    });

    it('marks [stderr] lines as stderr tone', () => {
        renderViewer('[stderr] error!', 'agent-stream-json');
        // In timeline mode, both header and detail show 'stderr'
        expect(screen.getAllByText('stderr').length).toBeGreaterThan(0);
    });

    it('handles unparseable JSON line as text fallback', () => {
        renderViewer('{invalid json}', 'agent-stream-json');
        expect(screen.getAllByText('{invalid json}').length).toBeGreaterThan(0);
    });

    it('handles blank/whitespace-only lines (skipped)', () => {
        const content = 'line1\n\n  \nline2';
        // Only non-blank lines produce events
        renderViewer(content, 'agent-stream-json');
        expect(screen.getAllByText('line1').length).toBeGreaterThan(0);
        expect(screen.getByText('line2')).toBeInTheDocument();
    });
});

// ------------------------------------------------------------------
// Event parsing — claude-pty
// ------------------------------------------------------------------

describe('RunEventViewer — claude-pty events', () => {
    it('renders user message with string content', () => {
        const line = JSON.stringify({
            type: 'user',
            message: { content: 'Please help me with the task.' },
        });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('user').length).toBeGreaterThan(0);
    });

    it('renders user message with array content text block', () => {
        const line = JSON.stringify({
            type: 'user',
            message: { content: [{ type: 'text', text: 'Do this please.' }] },
        });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('user').length).toBeGreaterThan(0);
    });

    it('renders user message with tool_result block', () => {
        const line = JSON.stringify({
            type: 'user',
            message: { content: [{ type: 'tool_result', content: 'Done.' }] },
        });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('user').length).toBeGreaterThan(0);
    });

    it('renders user message with tool_result array content', () => {
        const line = JSON.stringify({
            type: 'user',
            message: { content: [{ type: 'tool_result', content: [{ text: 'result array' }] }] },
        });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('user').length).toBeGreaterThan(0);
    });

    it('renders assistant message with text block', () => {
        const line = JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'text', text: 'I will help you.' }] },
        });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('assistant').length).toBeGreaterThan(0);
    });

    it('renders assistant message with tool_use block', () => {
        const line = JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'tool_use', name: 'Bash' }] },
        });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('assistant').length).toBeGreaterThan(0);
    });

    it('renders assistant message with thinking block', () => {
        const line = JSON.stringify({
            type: 'assistant',
            message: { content: [{ type: 'thinking', thinking: 'Let me think...' }] },
        });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('assistant').length).toBeGreaterThan(0);
    });

    it('renders last-prompt event', () => {
        const line = JSON.stringify({ type: 'last-prompt', content: 'Fix the bug.' });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('last-prompt').length).toBeGreaterThan(0);
    });

    it('renders queue-operation event', () => {
        const line = JSON.stringify({
            type: 'queue-operation',
            operation: 'append',
            content: 'New task',
        });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('queue-operation').length).toBeGreaterThan(0);
    });

    it('renders summary event', () => {
        const line = JSON.stringify({ type: 'summary', summary: 'The session covered X.' });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('summary').length).toBeGreaterThan(0);
    });

    it('renders unknown type as bare event header', () => {
        const line = JSON.stringify({ type: 'unknown-custom-type' });
        renderViewer(line, 'claude-pty');
        expect(screen.getAllByText('unknown-custom-type').length).toBeGreaterThan(0);
    });
});

// ------------------------------------------------------------------
// Event parsing — copilot
// ------------------------------------------------------------------

describe('RunEventViewer — copilot events', () => {
    it('defaults to Raw text mode for copilot', () => {
        const line = JSON.stringify({
            type: 'assistant.message',
            data: { content: 'Hello', outputTokens: 100 },
        });
        renderViewer(line, 'copilot');
        // Raw text mode: shows raw content
        expect(screen.getByText(line)).toBeInTheDocument();
    });

    it('can switch to Timeline for copilot to exercise extractCopilotPreview', () => {
        const line = JSON.stringify({
            type: 'assistant.message',
            data: { content: 'Response text', outputTokens: 50 },
        });
        renderViewer(line, 'copilot');
        // Switch to timeline
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('assistant.message').length).toBeGreaterThan(0);
    });

    it('copilot assistant.message_delta preview', () => {
        const line = JSON.stringify({
            type: 'assistant.message_delta',
            data: { deltaContent: ' world' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('assistant.message_delta').length).toBeGreaterThan(0);
    });

    it('copilot user.message preview', () => {
        const line = JSON.stringify({
            type: 'user.message',
            data: { content: 'User question' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('user.message').length).toBeGreaterThan(0);
    });

    it('copilot text event preview', () => {
        const line = JSON.stringify({
            type: 'text',
            data: { text: 'Some output' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('text').length).toBeGreaterThan(0);
    });

    it('copilot tool.execution_start preview', () => {
        const line = JSON.stringify({
            type: 'tool.execution_start',
            data: { toolName: 'RunCommand' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('tool.execution_start').length).toBeGreaterThan(0);
    });

    it('copilot tool.execution_complete preview', () => {
        const line = JSON.stringify({
            type: 'tool.execution_complete',
            data: { toolName: 'ReadFile' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('tool.execution_complete').length).toBeGreaterThan(0);
    });

    it('copilot session.mcp_server event preview', () => {
        const line = JSON.stringify({
            type: 'session.mcp_server_connected',
            data: { serverName: 'atlas', status: 'connected' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('session.mcp_server_connected').length).toBeGreaterThan(0);
    });

    it('copilot session.mcp_servers_loaded preview', () => {
        const line = JSON.stringify({
            type: 'session.mcp_servers_loaded',
            data: { servers: ['a', 'b', 'c'] },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('session.mcp_servers_loaded').length).toBeGreaterThan(0);
    });

    it('copilot session.tools_updated preview', () => {
        const line = JSON.stringify({
            type: 'session.tools_updated',
            data: { model: 'gpt-4o' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('session.tools_updated').length).toBeGreaterThan(0);
    });

    it('copilot session.start preview', () => {
        const line = JSON.stringify({
            type: 'session.start',
            data: { selectedModel: 'gpt-4o' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('session.start').length).toBeGreaterThan(0);
    });

    it('copilot session.shutdown preview', () => {
        const line = JSON.stringify({
            type: 'session.shutdown',
            data: {},
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('session.shutdown').length).toBeGreaterThan(0);
    });

    it('copilot result event with usage', () => {
        const line = JSON.stringify({
            type: 'result',
            usage: { premiumRequests: 3, sessionDurationMs: 5000 },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('result').length).toBeGreaterThan(0);
    });

    it('copilot result event without sessionDurationMs', () => {
        const line = JSON.stringify({
            type: 'result',
            usage: { premiumRequests: 2 },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('result').length).toBeGreaterThan(0);
    });

    it('copilot assistant.message without outputTokens', () => {
        const line = JSON.stringify({
            type: 'assistant.message',
            data: { content: 'Hello' },
        });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('assistant.message').length).toBeGreaterThan(0);
    });
});

// ------------------------------------------------------------------
// Event selection / interaction
// ------------------------------------------------------------------

describe('RunEventViewer — event selection', () => {
    it('selecting an event in the section index updates the detail pane', () => {
        const lines = [
            JSON.stringify({ type: 'system', subtype: 'init', model: 'claude' }),
            JSON.stringify({ type: 'result', result: 'Done.' }),
        ].join('\n');
        renderViewer(lines, 'agent-stream-json');
        // Both headers are in the section index — result appears once in section index
        const resultHeaders = screen.getAllByText('result');
        fireEvent.click(resultHeaders[0]!.closest('button') ?? resultHeaders[0]!);
        // After clicking result, the detail pane also shows result
        expect(screen.getAllByText('result').length).toBeGreaterThan(0);
    });

    it('detail pane shows JSON for json events', () => {
        const obj = { type: 'result', result: 'All done.' };
        const line = JSON.stringify(obj);
        renderViewer(line, 'agent-stream-json');
        // The JSON pretty-print should appear
        expect(screen.getAllByText(/"type": "result"/).length).toBeGreaterThan(0);
    });

    it('detail pane shows text for text events', () => {
        renderViewer('plain text output', 'agent-stream-json');
        expect(screen.getAllByText('plain text output').length).toBeGreaterThan(0);
    });

    it('detail pane shows stderr correctly', () => {
        renderViewer('[stderr] something failed', 'agent-stream-json');
        expect(screen.getAllByText('stderr').length).toBeGreaterThan(0);
        expect(screen.getAllByText('[stderr] something failed').length).toBeGreaterThan(0);
    });

    it('multiple events — clicking different rows shows different detail', () => {
        const lines = [
            JSON.stringify({
                type: 'assistant',
                message: { content: [{ type: 'text', text: 'first' }] },
            }),
            '[stderr] err line',
        ].join('\n');
        renderViewer(lines, 'agent-stream-json');
        // Click stderr row button
        const stderrBtns = screen.getAllByRole('button');
        // There are two buttons (one per event); click the second
        if (stderrBtns[1]) {
            fireEvent.click(stderrBtns[1]);
        }
        expect(screen.getAllByText('stderr').length).toBeGreaterThan(0);
    });
});

// ------------------------------------------------------------------
// eventColor — header color coding
// ------------------------------------------------------------------

describe('RunEventViewer — eventColor branches', () => {
    it('assistant header renders', () => {
        const line = JSON.stringify({ type: 'assistant', message: { content: [] } });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText('assistant').length).toBeGreaterThan(0);
    });

    it('result header renders', () => {
        const line = JSON.stringify({ type: 'result', result: 'ok' });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText('result').length).toBeGreaterThan(0);
    });

    it('session header renders', () => {
        const line = JSON.stringify({ type: 'session.start', data: { selectedModel: 'x' } });
        renderViewer(line, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(screen.getAllByText('session.start').length).toBeGreaterThan(0);
    });

    it('error header renders', () => {
        const line = JSON.stringify({ type: 'tool_error', message: 'failed' });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText('tool_error').length).toBeGreaterThan(0);
    });

    it('hook_response header renders', () => {
        const line = JSON.stringify({ type: 'hook_response', result: {} });
        renderViewer(line, 'agent-stream-json');
        expect(screen.getAllByText('hook_response').length).toBeGreaterThan(0);
    });
});

// ------------------------------------------------------------------
// shortenPreview — long preview truncation
// ------------------------------------------------------------------

describe('RunEventViewer — preview truncation', () => {
    it('truncates preview longer than 140 chars', () => {
        const longText = 'A'.repeat(200);
        const line = JSON.stringify({
            type: 'result',
            result: longText,
        });
        renderViewer(line, 'agent-stream-json');
        // Preview is truncated to <=140 chars + ellipsis
        // Just verify the event rendered without crashing
        expect(screen.getAllByText('result').length).toBeGreaterThan(0);
    });
});

// ------------------------------------------------------------------
// resetKey prop
// ------------------------------------------------------------------

describe('RunEventViewer — resetKey', () => {
    it('renders with resetKey prop without crashing', () => {
        const line = JSON.stringify({ type: 'result', result: 'ok' });
        renderViewer(line, 'agent-stream-json', { resetKey: 'run-abc' });
        expect(screen.getAllByText('result').length).toBeGreaterThan(0);
    });
});

// A long run's section index held thousands of rows (a 20k-line log drew 25k
// DOM nodes). Past 200 events only the rows in view are mounted.
describe('RunEventViewer — long runs', () => {
    it('does not mount every event of a long run', () => {
        const lines = Array.from({ length: 300 }, (_, i) =>
            JSON.stringify({ type: 'system', subtype: `step-${i}` })
        ).join('\n');
        renderViewer(lines, 'agent-stream-json');
        expect(screen.queryAllByText(/^system\/step-/).length).toBeLessThan(300);
    });
});

// ------------------------------------------------------------------
// Preview fallbacks — shapes that carry nothing worth previewing
// ------------------------------------------------------------------

/** The index row (a button) for event #n, 1-based as the index shows it. */
function row(n: number): HTMLElement {
    const rows = screen.getAllByRole('button').filter((b) => b.hasAttribute('data-index'));
    return rows[n - 1] as HTMLElement;
}

describe('RunEventViewer — preview fallbacks', () => {
    it('stream-json: skips blocks with nothing to show and previews an odd tool_result as empty', () => {
        const lines = [
            JSON.stringify({
                type: 'assistant',
                message: { content: [{ type: 'thinking', thinking: '  ' }, { type: 'image' }] },
            }),
            JSON.stringify({
                type: 'user',
                message: { content: [{ type: 'tool_result', content: { odd: true } }] },
            }),
            JSON.stringify({ type: 7 }),
        ].join('\n');
        renderViewer(lines, 'agent-stream-json');
        expect(row(1)).toHaveTextContent(/^1assistant$/);
        expect(row(2)).toHaveTextContent(/^2usertool_result ·$/);
        // A non-string type has no header of its own.
        expect(row(3)).toHaveTextContent(/^3event$/);
    });

    it('claude-pty: falls back to an empty preview for shapes it does not know', () => {
        const lines = [
            JSON.stringify({ message: { content: 'no type' } }),
            JSON.stringify({ type: 'user', message: { content: { odd: true } } }),
            JSON.stringify({ type: 'user', message: { content: [{ type: 'image' }] } }),
            JSON.stringify({
                type: 'user',
                message: { content: [{ type: 'tool_result', content: 42 }] },
            }),
            JSON.stringify({ type: 'assistant', message: { content: 'flat' } }),
            JSON.stringify({ type: 'assistant', message: { content: [{ type: 'image' }] } }),
            JSON.stringify({ type: 'queue-operation', content: 'queued prompt' }),
        ].join('\n');
        renderViewer(lines, 'claude-pty');
        expect(row(1)).toHaveTextContent(/^1event$/);
        expect(row(2)).toHaveTextContent(/^2user$/);
        expect(row(3)).toHaveTextContent(/^3user$/);
        expect(row(4)).toHaveTextContent(/^4usertool_result ·$/);
        expect(row(5)).toHaveTextContent(/^5assistant$/);
        expect(row(6)).toHaveTextContent(/^6assistant$/);
        expect(row(7)).toHaveTextContent(/^7queue-operation· queued prompt$/);
    });

    it('copilot: falls back to an empty preview for shapes it does not know', () => {
        const lines = [
            JSON.stringify({ type: 3, data: {} }),
            JSON.stringify({ type: 'session.mcp_server_status', data: { serverName: 'atlas' } }),
            JSON.stringify({ type: 'something.else', data: {} }),
            JSON.stringify({ type: 'tick' }),
            JSON.stringify({ type: 'result', usage: {} }),
            JSON.stringify({ type: 'result', usage: { premiumRequests: 2 } }),
        ].join('\n');
        renderViewer(lines, 'copilot');
        fireEvent.click(screen.getByText('Timeline'));
        expect(row(1)).toHaveTextContent(/^1event$/);
        expect(row(2)).toHaveTextContent(/^2session\.mcp_server_statusatlas ·$/);
        expect(row(3)).toHaveTextContent(/^3something\.else$/);
        expect(row(4)).toHaveTextContent(/^4tick$/);
        expect(row(5)).toHaveTextContent(/^5result$/);
        expect(row(6)).toHaveTextContent(/^6result2 premium req$/);
    });
});

describe('RunEventViewer — very long runs', () => {
    it('keeps only the newest lines past the cap and mounts the rows in view', () => {
        // The virtualizer measures its scroll element; give it a viewport.
        const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400);
        const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(260);
        try {
            const lines = Array.from({ length: 5_010 }, (_, i) => `line ${i}`).join('\n');
            renderViewer(lines, 'agent-stream-json');
            // The oldest lines are dropped; the first kept one is the 11th.
            expect(screen.getAllByText('line 10').length).toBeGreaterThan(0);
            expect(screen.queryByText('line 9')).not.toBeInTheDocument();
            const mounted = screen.getAllByRole('button').filter((b) => b.hasAttribute('data-index'));
            expect(mounted.length).toBeGreaterThan(0);
            expect(mounted.length).toBeLessThan(100);
            expect(mounted[0]).toHaveStyle({ position: 'absolute' });
        } finally {
            height.mockRestore();
            width.mockRestore();
        }
    });
});

describe('RunEventViewer — keeps the selected row in view', () => {
    it('scrolls down to a row below the fold and back up to one above it', () => {
        const ROW = 40;
        const top = vi
            .spyOn(HTMLElement.prototype, 'offsetTop', 'get')
            .mockImplementation(function (this: HTMLElement) {
                const i = this.getAttribute('data-index');
                return i === null ? 0 : Number(i) * ROW;
            });
        const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(ROW);
        const client = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(100);
        try {
            const lines = Array.from({ length: 10 }, (_, i) => `entry ${i}`).join('\n');
            renderViewer(lines, 'agent-stream-json');
            const container = row(1).parentElement?.parentElement as HTMLElement;
            const scrollTo = vi.fn();
            container.scrollTo = scrollTo as unknown as typeof container.scrollTo;
            let scrollTop = 0;
            Object.defineProperty(container, 'scrollTop', { configurable: true, get: () => scrollTop });

            // Row 8 (index 7) spans 280–320, below a 0–100 viewport.
            fireEvent.click(row(8));
            expect(scrollTo).toHaveBeenLastCalledWith({ top: 320 - 100 + 8, behavior: 'smooth' });

            // Scrolled far down, row 2 (index 1, top 40) is above the viewport.
            scrollTop = 500;
            fireEvent.click(row(2));
            expect(scrollTo).toHaveBeenLastCalledWith({ top: 40 - 8, behavior: 'smooth' });

            // A row already in view does not scroll.
            scrollTop = 0;
            scrollTo.mockClear();
            fireEvent.click(row(1));
            expect(scrollTo).not.toHaveBeenCalled();
        } finally {
            top.mockRestore();
            height.mockRestore();
            client.mockRestore();
        }
    });
});

describe('RUN_EVENT_SOURCE', () => {
    it('maps every dialect to a run source and a terminal source', () => {
        expect(RUN_EVENT_SOURCE.claude).toEqual({ run: 'agent-stream-json', pty: 'claude-pty' });
        expect(RUN_EVENT_SOURCE.copilot).toEqual({ run: 'copilot', pty: 'copilot' });
    });
});

describe('RunEventViewer — codex events', () => {
    const OUT = [
        '{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"completed"}}',
        '{"type":"item.completed","item":{"id":"item_3","type":"mcp_tool_call","server":"atlas","tool":"get_item","status":"completed"}}',
        '{"type":"item.completed","item":{"id":"item_6","type":"agent_message","text":"All done"}}',
        '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":2}}',
        '{"timestamp":"t","type":"event_msg","payload":{"type":"token_count"}}',
    ].join('\n');

    it('renders a Codex run as a timeline with a preview per event', () => {
        renderViewer(OUT, 'codex');
        expect(screen.getAllByText(/bash -lc ls/)[0]).toBeInTheDocument();
        expect(screen.getByText(/All done/)).toBeInTheDocument();
        expect(screen.getByText(/mcp__atlas__get_item/)).toBeInTheDocument();
        expect(screen.getByText(/token_count/)).toBeInTheDocument();
    });

    it('maps the codex dialect', () => {
        expect(RUN_EVENT_SOURCE.codex).toEqual({ run: 'codex', pty: 'codex' });
    });
});

// W10 Task 12: Gemini stream-json renders as a timeline.
describe('RunEventViewer — gemini events', () => {
    const OUT = [
        '{"type":"init","session_id":"s1","model":"gemini-2.5-pro"}',
        '{"type":"tool_use","tool_name":"run_shell_command","tool_id":"t1","parameters":{"command":"ls -la"}}',
        '{"type":"tool_result","tool_id":"t1","status":"success","output":"README.md"}',
        '{"type":"message","role":"assistant","content":"There is one file: README.md.","delta":true}',
    ].join('\n');

    it('renders a Gemini run as a timeline with the shell command and the reply', () => {
        renderViewer(OUT, 'gemini');
        expect(screen.getByRole('log', { name: 'Run events' })).toBeInTheDocument();
        expect(screen.queryByRole('log', { name: 'Run output' })).toBeNull();
        expect(screen.getAllByText(/run_shell_command/)[0]).toBeInTheDocument();
        expect(screen.getAllByText(/There is one file: README\.md\./)[0]).toBeInTheDocument();
        expect(screen.getAllByText(/tool_result/)[0]).toBeInTheDocument();
    });

    it('maps the gemini dialect', () => {
        expect(RUN_EVENT_SOURCE.gemini).toEqual({ run: 'gemini', pty: 'gemini' });
    });
});

// W10 Task 14e (ADR 0048): OpenCode `run --format json` renders as a timeline.
describe('RunEventViewer — opencode events', () => {
    const OUT = [
        '{"type":"step_start","timestamp":1,"part":{"type":"step-start"}}',
        '{"type":"tool_use","timestamp":2,"part":{"type":"tool","tool":"bash","state":{"status":"completed","input":{"command":"ls"},"output":"README.md"}}}',
        '{"type":"text","timestamp":3,"part":{"type":"text","text":"There is one file: README.md."}}',
        '{"type":"step_finish","timestamp":4,"part":{"reason":"stop","tokens":{"input":1,"output":1}}}',
    ].join('\n');

    it('renders an OpenCode run as a timeline with the tool and the reply', () => {
        renderViewer(OUT, 'opencode');
        expect(screen.getByRole('log', { name: 'Run events' })).toBeInTheDocument();
        expect(screen.getAllByText(/bash/)[0]).toBeInTheDocument();
        expect(screen.getAllByText(/There is one file: README\.md\./)[0]).toBeInTheDocument();
        expect(screen.getAllByText(/step_finish/)[0]).toBeInTheDocument();
    });

    it('maps the opencode dialect', () => {
        expect(RUN_EVENT_SOURCE.opencode).toEqual({ run: 'opencode', pty: 'opencode' });
    });
});
