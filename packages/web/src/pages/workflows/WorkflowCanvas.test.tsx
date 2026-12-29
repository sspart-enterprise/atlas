// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createEvent, fireEvent, screen, within } from '@testing-library/react';
import Box from '@mui/material/Box';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeAgent } from '../../test-utils/factories.js';
import { makeWorkflow, stubReactFlowDom } from '../../test-utils/workflowFixtures.js';
import { toFlow } from './graph.js';
import type { ICanvasContext } from './WorkflowNodes.js';
import { WorkflowCanvas, openingNodes } from './WorkflowCanvas.js';

beforeAll(stubReactFlowDom);

const workflow = makeWorkflow();

function context(overrides: Partial<ICanvasContext> = {}): ICanvasContext {
    return {
        agentsById: new Map([
            ['agent-coder', makeAgent({ id: 'agent-coder', name: 'Coder' })],
            ['agent-reviewer', makeAgent({ id: 'agent-reviewer', name: 'Reviewer' })],
        ]),
        workflowsById: new Map(),
        errorNodeIds: new Set(),
        runStates: null,
        delivery: workflow,
        ...overrides,
    };
}

function mount(props: Partial<Parameters<typeof WorkflowCanvas>[0]> = {}) {
    const flow = toFlow(workflow.graph);
    renderWithProviders(
        <WorkflowCanvas nodes={flow.nodes} edges={flow.edges} context={context()} {...props} />
    );
    return screen.getByTestId('workflow-canvas');
}

/** A DataTransfer stand-in: jsdom ships no constructor for one. */
function dataTransfer(payload?: string) {
    return {
        dropEffect: 'none',
        effectAllowed: 'none',
        getData: vi.fn(() => payload ?? ''),
        setData: vi.fn(),
    } as unknown as DataTransfer & { dropEffect: string };
}

describe('WorkflowCanvas', () => {
    // Edges are not asserted here: ReactFlow only draws an edge once both its
    // nodes have been measured, and jsdom's no-op ResizeObserver never reports
    // a size. `graph.test.ts` covers the edge shapes the canvas is handed.
    it('draws every node of the graph it is handed, through its own node types', () => {
        const canvas = mount();
        expect(within(canvas).getByTestId('wf-node-coder')).toBeInTheDocument();
        expect(within(canvas).getByText('Reviewer')).toBeInTheDocument();
        expect(within(canvas).getByText('Start')).toBeInTheDocument();
        expect(canvas.querySelectorAll('.react-flow__node').length).toBe(4);
    });

    it('draws For-each, Condition, HTTP, Extract and a skipped End with what each does', () => {
        const at = (y: number) => ({ x: 0, y });
        const graph = {
            nodes: [
                { id: 'start', type: 'start' as const, position: at(0) },
                { id: 'fe', type: 'foreach' as const, sub_workflow_id: 'wf-loop', max_parallel: 3, position: at(130) },
                { id: 'fe2', type: 'foreach' as const, position: at(260) },
                { id: 'co', type: 'condition' as const, expression: 'a == b', position: at(390) },
                { id: 'co2', type: 'condition' as const, position: at(520) },
                { id: 'ht', type: 'http' as const, label: 'ping', http: { method: 'POST' as const, url: 'https://api.x.io/v1/a?q=1' }, position: at(650) },
                { id: 'ht1', type: 'http' as const, http: { method: 'GET' as const, url: 'https://x.io/' }, position: at(660) },
                { id: 'ht2', type: 'http' as const, http: { method: 'GET' as const, url: '{{base}}/x' }, position: at(670) },
                { id: 'ht3', type: 'http' as const, position: at(680) },
                { id: 'ex', type: 'extract' as const, label: 'ver', extract: { file: 'a.txt', mode: 'regex' as const, pattern: 'x', var: 'v' }, position: at(780) },
                { id: 'ex2', type: 'extract' as const, position: at(910) },
                { id: 'end', type: 'end' as const, result: 'skipped' as const, position: at(1040) },
            ],
            edges: [],
        };
        const flow = toFlow(graph);
        const loop = makeWorkflow({ id: 'wf-loop', name: 'Per repo', input_kind: 'repo' });
        renderWithProviders(
            <WorkflowCanvas
                nodes={flow.nodes}
                edges={flow.edges}
                context={context({ workflowsById: new Map([['wf-loop', loop]]) })}
            />
        );
        expect(screen.getByText('Per repo')).toBeInTheDocument();
        expect(screen.getByText('max 3 at once')).toBeInTheDocument();
        expect(screen.getByText('Choose a loop workflow')).toBeInTheDocument();
        expect(screen.getByText('max 5 at once')).toBeInTheDocument();
        expect(screen.getByText('a == b')).toBeInTheDocument();
        expect(screen.getByText('No expression yet')).toBeInTheDocument();
        expect(screen.getAllByText('true')).toHaveLength(2);
        expect(screen.getAllByText('false')).toHaveLength(2);
        expect(screen.getByText('POST api.x.io/v1/a')).toBeInTheDocument();
        expect(screen.getByText('GET x.io')).toBeInTheDocument();
        expect(screen.getByText('GET {{base}}/x')).toBeInTheDocument();
        expect(screen.getAllByText('No URL yet')).toHaveLength(1);
        expect(screen.getByText('v ← a.txt')).toBeInTheDocument();
        expect(screen.getByText('Not set up yet')).toBeInTheDocument();
        expect(screen.getByText('Counts as skipped')).toBeInTheDocument();
    });

    it('shows a For-each step’s completed+skipped / total badge during a run', () => {
        const graph = {
            nodes: [
                { id: 'start', type: 'start' as const, position: { x: 0, y: 0 } },
                { id: 'fe', type: 'foreach' as const, sub_workflow_id: 'wf-loop', position: { x: 0, y: 130 } },
            ],
            edges: [],
        };
        const flow = toFlow(graph);
        renderWithProviders(
            <WorkflowCanvas
                nodes={flow.nodes}
                edges={flow.edges}
                context={context({
                    runStates: new Map([['fe', { state: 'current', visits: 1, foreach: { done: 3, total: 5 } }]]),
                })}
            />
        );
        expect(screen.getByTestId('foreach-progress')).toHaveTextContent('3/5');
    });

    it('draws a gate step named after its checker agent', () => {
        // A Script step is named after the Owner's label, and its caption shows
        // the command that will run.
        const graph = {
            nodes: [
                { id: 'start', type: 'start' as const, position: { x: 0, y: 0 } },
                {
                    id: 'cov',
                    type: 'script' as const,
                    label: 'Tests',
                    command: 'pnpm test',
                    position: { x: 0, y: 130 },
                },
                { id: 'end', type: 'end' as const, position: { x: 0, y: 260 } },
            ],
            edges: [
                { id: 'e1', source: 'start', target: 'cov', kind: 'pass' as const },
                { id: 'e2', source: 'cov', target: 'end', kind: 'pass' as const },
            ],
        };
        const flow = toFlow(graph);
        renderWithProviders(
            <WorkflowCanvas nodes={flow.nodes} edges={flow.edges} context={context()} />
        );
        const canvas = screen.getByTestId('workflow-canvas');
        expect(within(canvas).getByText('Tests')).toBeInTheDocument();
        expect(within(canvas).getByText('pnpm test')).toBeInTheDocument();
    });

    it('names an unlabelled Script step by default, and says when it still needs a command', () => {
        const graph = {
            nodes: [
                { id: 'start', type: 'start' as const, position: { x: 0, y: 0 } },
                { id: 'build', type: 'script' as const, command: '', position: { x: 0, y: 130 } },
                { id: 'end', type: 'end' as const, position: { x: 0, y: 260 } },
            ],
            edges: [
                { id: 'e1', source: 'start', target: 'build', kind: 'pass' as const },
                { id: 'e2', source: 'build', target: 'end', kind: 'pass' as const },
            ],
        };
        const flow = toFlow(graph);
        renderWithProviders(<WorkflowCanvas nodes={flow.nodes} edges={flow.edges} context={context()} />);
        const canvas = screen.getByTestId('workflow-canvas');
        expect(within(canvas).getByText('Script')).toBeInTheDocument();
        expect(within(canvas).getByText('Repo test command')).toBeInTheDocument();
    });

    it('renders overlay children inside the canvas', () => {
        // The run view passes its legend in as a child; it has to land inside
        // the ReactFlow viewport so it floats over the graph.
        const canvas = mount({ children: <Box data-testid="overlay">Legend</Box> });
        expect(within(canvas).getByTestId('overlay')).toBeInTheDocument();
    });

    // Without preventDefault on dragover the browser refuses the drop
    // entirely, so dragging a palette chip onto the canvas would do nothing.
    it('accepts a palette drag and reports it as a move', () => {
        const canvas = mount();
        const transfer = dataTransfer();
        const event = createEvent.dragOver(canvas, { dataTransfer: transfer });
        fireEvent(canvas, event);
        expect(event.defaultPrevented).toBe(true);
        expect(transfer.dropEffect).toBe('move');
    });

    it('hands the drop to its owner', () => {
        const onDrop = vi.fn();
        const canvas = mount({ onDrop });
        fireEvent.drop(canvas, { dataTransfer: dataTransfer('{"type":"owner"}') });
        expect(onDrop).toHaveBeenCalledTimes(1);
    });

    // On a phone the canvas is a read-only picture of the workflow: refusing
    // the dragover is what stops a drop landing at all, so the handler must
    // not be the only guard.
    it('refuses drags and drops when read-only', () => {
        const onDrop = vi.fn();
        const canvas = mount({ readOnly: true, onDrop });
        const transfer = dataTransfer();
        const event = createEvent.dragOver(canvas, { dataTransfer: transfer });
        fireEvent(canvas, event);
        expect(event.defaultPrevented).toBe(false);
        expect(transfer.dropEffect).toBe('none');

        fireEvent.drop(canvas, { dataTransfer: dataTransfer('{"type":"owner"}') });
        expect(onDrop).not.toHaveBeenCalled();
    });

    it('lets nodes be dragged and selected by default', () => {
        expect(mount().querySelector('.react-flow__node')).toHaveClass('draggable', 'selectable');
    });

    // readOnly has to reach ReactFlow itself, not just the drop handler —
    // otherwise a phone user could still drag nodes around a graph they
    // cannot save.
    it('takes the drag and select affordances off the nodes when read-only', () => {
        const node = mount({ readOnly: true }).querySelector('.react-flow__node');
        expect(node).not.toHaveClass('draggable');
        expect(node).not.toHaveClass('selectable');
    });
});

describe('openingNodes', () => {
    it('frames the top of a long flow, not the whole graph', () => {
        const nodes = Array.from({ length: 40 }, (_, i) => ({
            id: `n${i}`,
            type: 'agent',
            position: { x: 0, y: (39 - i) * 100 },
            data: {},
        })) as unknown as Parameters<typeof openingNodes>[0];
        // Sorted by y, so the last-declared (top-most) nodes come first.
        expect(openingNodes(nodes).map((n) => n.id)).toEqual(['n39', 'n38', 'n37', 'n36', 'n35']);
    });

    it('frames everything when the flow is short', () => {
        const nodes = [{ id: 'a', position: { x: 0, y: 0 } }, { id: 'b', position: { x: 0, y: 50 } }] as unknown as Parameters<typeof openingNodes>[0];
        expect(openingNodes(nodes)).toEqual([{ id: 'a' }, { id: 'b' }]);
    });
});
