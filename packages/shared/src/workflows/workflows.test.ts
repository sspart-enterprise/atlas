// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import {
    WorkflowGraphSchema,
    WorkflowStepSchema,
    WorkflowStepsError,
    buildWorkflowGraph,
    foreachChildState,
    FOREACH_CHILD_STATES,
    validateWorkflowGraph,
    parseConditionExpression,
    type IWorkflowEdge,
    type IWorkflowGraph,
    type IWorkflowNode,
    type WorkflowEdgeKind,
    type WorkflowNodeType,
} from './index.js';

const node = (id: string, type: WorkflowNodeType, extra: Partial<IWorkflowNode> = {}): IWorkflowNode => ({
    id,
    type,
    position: { x: 0, y: 0 },
    ...extra,
});

const edge = (source: string, target: string, kind: WorkflowEdgeKind = 'pass'): IWorkflowEdge => ({
    id: `${source}-${kind}-${target}`,
    source,
    target,
    kind,
});

// Start → Coder → Reviewer → End, with Reviewer failing back to Coder.
function devGraph(): IWorkflowGraph {
    return {
        nodes: [
            node('start', 'start'),
            node('coder', 'agent', { agent_id: 'agent-coder' }),
            node('review', 'agent', { agent_id: 'agent-code-reviewer' }),
            node('end', 'end'),
        ],
        edges: [edge('start', 'coder'), edge('coder', 'review'), edge('review', 'end'), edge('review', 'coder', 'fail')],
    };
}

const errorsOf = (graph: IWorkflowGraph): string[] =>
    validateWorkflowGraph(graph).map((e) => `${e.node_id ?? '*'}: ${e.message}`);

describe('WorkflowGraphSchema', () => {
    it('accepts a well-formed graph', () => {
        expect(WorkflowGraphSchema.safeParse(devGraph()).success).toBe(true);
    });

    it('rejects an unknown node type', () => {
        const graph = { nodes: [{ id: 'x', type: 'parallel', position: { x: 0, y: 0 } }], edges: [] };
        expect(WorkflowGraphSchema.safeParse(graph).success).toBe(false);
    });
});

describe('validateWorkflowGraph', () => {
    it('accepts a fail edge that loops back', () => {
        expect(errorsOf(devGraph())).toEqual([]);
    });

    it('rejects an empty graph', () => {
        expect(errorsOf({ nodes: [], edges: [] })).toEqual([
            '*: A workflow needs exactly one Start node',
            '*: A workflow needs at least one End node',
        ]);
    });

    it('rejects duplicate node ids and a second Start', () => {
        const graph = devGraph();
        graph.nodes.push(node('start', 'start'));
        expect(errorsOf(graph)).toEqual([
            '*: Node ids must be unique',
            '*: A workflow needs exactly one Start node',
        ]);
    });

    it('rejects edges from or to a missing node', () => {
        const graph = devGraph();
        graph.edges.push(edge('coder', 'ghost', 'fail'), edge('ghost', 'end', 'fail'));
        expect(errorsOf(graph)).toEqual([
            '*: Connection coder-fail-ghost points at a node that does not exist',
            '*: Connection ghost-fail-end points at a node that does not exist',
        ]);
    });

    it('rejects an agent node with no agent and a misplaced agent_id / sub_workflow_id / label', () => {
        const graph = devGraph();
        graph.nodes[0] = node('start', 'start', { agent_id: 'agent-coder' });
        graph.nodes[1] = node('coder', 'agent', { sub_workflow_id: 'wf-x' });
        graph.nodes[2] = node('review', 'agent', { agent_id: 'agent-reviewer', label: 'qa' });
        expect(errorsOf(graph)).toEqual([
            'start: Only agent steps reference an agent',
            'coder: Choose an agent for this node',
            'coder: Only Sub-tasks and For-each steps take a sub-workflow',
            'review: Only Sub-tasks, Script, HTTP, Extract and For-each steps take a label',
        ]);
    });

    // Start → PO → Sub-tasks(dev) → Sub-tasks(qa) → End.
    function taskGraph(): IWorkflowGraph {
        return {
            nodes: [
                node('start', 'start'),
                node('po', 'agent', { agent_id: 'agent-po-writer' }),
                node('build', 'subtasks', { sub_workflow_id: 'wf-build' }),
                node('test', 'subtasks', { sub_workflow_id: 'wf-test', label: 'qa' }),
                node('end', 'end'),
            ],
            edges: [edge('start', 'po'), edge('po', 'build'), edge('build', 'test'), edge('test', 'end')],
        };
    }

    it('accepts Sub-tasks steps in a Task workflow', () => {
        expect(validateWorkflowGraph(taskGraph(), 'item')).toEqual([]);
    });

    it('requires a sub-workflow on a Sub-tasks step and forbids its fail connection', () => {
        const graph = taskGraph();
        graph.nodes[2] = node('build', 'subtasks');
        graph.edges.push(edge('test', 'po', 'fail'));
        expect(errorsOf(graph)).toEqual([
            'build: Choose the sub-workflow for these sub-tasks',
            'test: Only agent, script, HTTP, extract and for-each steps can have a fail connection',
        ]);
    });

    describe('script steps', () => {
        // Start -> script -> End, with the script failing to a fixer that loops back.
        // The Owner types the command; Atlas runs it. No AI picks it.
        function scriptGraph(): IWorkflowGraph {
            return {
                nodes: [
                    node('start', 'start'),
                    node('build', 'script', { command: 'npm run build' }),
                    node('fixer', 'agent', { agent_id: 'agent-coder' }),
                    node('end', 'end'),
                ],
                edges: [
                    edge('start', 'build'),
                    edge('build', 'end'),
                    edge('build', 'fixer', 'fail'),
                    edge('fixer', 'build'),
                ],
            };
        }

        it('accepts a script that fails to a fixer which loops back to it', () => {
            // The cycle runs through a fail edge, so `loop_count` advances on
            // every traversal and `max_loops` bounds it.
            expect(errorsOf(scriptGraph())).toEqual([]);
        });

        it('accepts a script saved with an empty command (it parks at run time, not here)', () => {
            const graph = scriptGraph();
            graph.nodes[1] = node('build', 'script', { command: '' });
            expect(errorsOf(graph)).toEqual([]);
        });

        it('rejects an agent on a script step and a command on any other step', () => {
            const graph = scriptGraph();
            graph.nodes[1] = node('build', 'script', { agent_id: 'agent-coder', command: 'npm run build' });
            expect(errorsOf(graph)).toContain('build: Only agent steps reference an agent');
            const agent = scriptGraph();
            agent.nodes[2] = node('fixer', 'agent', { agent_id: 'agent-coder', command: 'npm test' });
            expect(errorsOf(agent)).toContain('fixer: Only Script steps take a command');
        });

        it('allows a script at most one fail connection', () => {
            const graph = scriptGraph();
            graph.nodes.push(node('other', 'agent', { agent_id: 'agent-hygiene-fixer' }));
            graph.edges.push(edge('build', 'other', 'fail'), edge('other', 'end'));
            expect(errorsOf(graph)).toEqual(['build: At most one fail connection']);
        });

        it('still requires exactly one pass connection from a script', () => {
            const graph = scriptGraph();
            graph.edges = graph.edges.filter((e) => !(e.source === 'build' && e.kind === 'pass'));
            expect(errorsOf(graph)).toContain('build: Needs exactly one pass connection');
        });

        it('parses a script node through the graph schema, keeping its command', () => {
            const parsed = WorkflowGraphSchema.safeParse(scriptGraph());
            expect(parsed.success).toBe(true);
            expect(parsed.success && parsed.data.nodes[1]?.command).toBe('npm run build');
        });

        // ADR 0024 deleted the field. A saved graph that still carries one is
        // rewritten by migration 020; anything else is a graph Atlas never
        // wrote, and the schema drops the key rather than honouring it.
        it('does not carry a script_id through the schema any more', () => {
            const graph = scriptGraph() as IWorkflowGraph & { nodes: Array<Record<string, unknown>> };
            graph.nodes[1] = { ...graph.nodes[1], script_id: 'gate-coverage' } as never;
            const parsed = WorkflowGraphSchema.safeParse(graph);
            expect(parsed.success).toBe(true);
            expect(parsed.success && 'script_id' in parsed.data.nodes[1]!).toBe(false);
        });
    });

    it('allows Sub-tasks steps only in workflows that run on a Task', () => {
        for (const kind of ['none', 'sub_task'] as const) {
            expect(validateWorkflowGraph(taskGraph(), kind).map((e) => e.node_id)).toEqual(['build', 'test']);
        }
    });

    it('rejects a Sub-tasks label longer than 40 characters', () => {
        const graph = taskGraph();
        graph.nodes[3] = node('test', 'subtasks', { sub_workflow_id: 'wf-test', label: 'x'.repeat(41) });
        expect(WorkflowGraphSchema.safeParse(graph).success).toBe(false);
    });

    it('rejects connections into Start and out of End', () => {
        const graph = devGraph();
        graph.nodes.push(node('owner', 'owner'));
        graph.edges.push(edge('end', 'owner'), edge('owner', 'start'));
        // start → coder → review → end → owner → start is also an all-pass loop.
        expect(errorsOf(graph)).toEqual([
            'start: Nothing can connect into Start',
            'end: End cannot have outgoing connections',
            'start: Pass connections form a loop; loop back with a fail connection instead',
        ]);
    });

    it('requires exactly one pass connection and limits fail connections', () => {
        const graph = devGraph();
        graph.nodes.push(node('owner', 'owner'), node('end2', 'end'));
        graph.edges.push(
            edge('start', 'end2', 'fail'),
            edge('coder', 'end2'),
            edge('coder', 'owner', 'fail'),
            edge('coder', 'end', 'fail'),
        );
        expect(errorsOf(graph)).toEqual([
            'start: Only agent, script, HTTP, extract and for-each steps can have a fail connection',
            'coder: Needs exactly one pass connection',
            'coder: At most one fail connection',
            'owner: Needs exactly one pass connection',
        ]);
    });

    it('rejects nodes that Start cannot reach', () => {
        const graph = devGraph();
        graph.nodes.push(node('orphan', 'agent', { agent_id: 'agent-coder' }));
        graph.edges.push(edge('orphan', 'end'));
        expect(errorsOf(graph)).toEqual(['orphan: Not reachable from Start']);
    });

    it('rejects a loop made only of pass connections', () => {
        const graph = devGraph();
        // Every node still has exactly one pass edge; only the loop is wrong.
        // DFS from start reaches coder again while it is still `visiting`.
        graph.edges = [edge('start', 'coder'), edge('coder', 'review'), edge('review', 'coder'), edge('review', 'end', 'fail')];
        expect(errorsOf(graph)).toEqual([
            'coder: Pass connections form a loop; loop back with a fail connection instead',
        ]);
    });
});

describe('buildWorkflowGraph (ADR 0051)', () => {
    it('lays steps out top to bottom on pass edges, with a fail loop back', () => {
        const graph = buildWorkflowGraph([{ agent_id: 'coder' }, { script: 'npm test', label: 'Tests', on_fail: 0 }, { owner: true }]);
        expect(graph.nodes.map((n) => [n.type, n.position.y])).toEqual([
            ['start', 0],
            ['agent', 140],
            ['script', 280],
            ['owner', 420],
            ['end', 560],
        ]);
        expect(graph.nodes[2]).toMatchObject({ command: 'npm test', label: 'Tests' });
        expect(graph.edges.filter((e) => e.kind === 'fail')).toEqual([{ id: 'fail-step-2', source: 'step-2', target: 'step-1', kind: 'fail' }]);
        expect(validateWorkflowGraph(graph)).toEqual([]);
        expect(WorkflowGraphSchema.safeParse(graph).success).toBe(true);
    });

    it('builds a Sub-tasks step and an unlabelled script', () => {
        const graph = buildWorkflowGraph([{ subtasks: 'sub-wf', label: 'backend' }, { script: 'make' }]);
        expect(graph.nodes[1]).toMatchObject({ type: 'subtasks', sub_workflow_id: 'sub-wf', label: 'backend' });
        expect(graph.nodes[2]).not.toHaveProperty('label');
        expect(validateWorkflowGraph(graph, 'item')).toEqual([]);
        expect(buildWorkflowGraph([{ subtasks: 'x' }]).nodes[1]).not.toHaveProperty('label');
    });

    it('refuses an on_fail that names itself or no step', () => {
        expect(() => buildWorkflowGraph([{ agent_id: 'a', on_fail: 0 }])).toThrow(WorkflowStepsError);
        expect(() => buildWorkflowGraph([{ agent_id: 'a', on_fail: 3 }])).toThrow(/on_fail/);
    });

    it("'skip' sends a failure or a false condition to one skipped End, added only when named (I6)", () => {
        const graph = buildWorkflowGraph([
            { script: 'grep -q net8 x', label: 'filter', on_fail: 'skip' },
            { condition: 'tf contains net8', else_step: 'skip' },
            { agent_id: 'coder' },
        ]);
        const skipped = graph.nodes.filter((n) => n.type === 'end' && n.result === 'skipped');
        expect(skipped).toEqual([{ id: 'end-skipped', type: 'end', result: 'skipped', position: { x: 320, y: 560 } }]);
        expect(graph.edges.filter((e) => e.kind === 'fail')).toEqual([
            { id: 'fail-step-1', source: 'step-1', target: 'end-skipped', kind: 'fail' },
            { id: 'fail-step-2', source: 'step-2', target: 'end-skipped', kind: 'fail' },
        ]);
        // No pass edge runs into or out of it.
        expect(graph.edges.filter((e) => e.kind === 'pass' && (e.source === 'end-skipped' || e.target === 'end-skipped'))).toEqual([]);
        expect(validateWorkflowGraph(graph, 'repo')).toEqual([]);
        expect(WorkflowStepSchema.safeParse({ agent_id: 'a', on_fail: 'skip' }).success).toBe(true);
        expect(WorkflowStepSchema.safeParse({ agent_id: 'a', on_fail: 'other' }).success).toBe(false);
        expect(buildWorkflowGraph([{ agent_id: 'a' }]).nodes.some((n) => n.id === 'end-skipped')).toBe(false);
    });

    it("refuses 'skip' when the workflow is known not to be a repo workflow", () => {
        expect(() => buildWorkflowGraph([{ agent_id: 'a', on_fail: 'skip' }], 'none')).toThrow(/only a repo workflow/);
        expect(() => buildWorkflowGraph([{ condition: 'a == 1', else_step: 'skip' }], 'item')).toThrow(WorkflowStepsError);
        expect(buildWorkflowGraph([{ agent_id: 'a', on_fail: 'skip' }], 'repo').nodes.some((n) => n.result === 'skipped')).toBe(true);
        expect(buildWorkflowGraph([{ agent_id: 'a' }], 'none').nodes.some((n) => n.result === 'skipped')).toBe(false);
    });

    it('validates step shapes', () => {
        expect(WorkflowStepSchema.safeParse({ agent_id: 'a', command: 'x' }).success).toBe(false);
        expect(WorkflowStepSchema.safeParse({ owner: true }).success).toBe(true);
    });
});

describe('foreach, condition, http and extract steps', () => {
    const http = { method: 'GET' as const, url: 'https://x.test/{{a}}' };
    const extract = { file: 'pom.xml', mode: 'xml' as const, pattern: '//a', var: 'tf' };
    const wrap = (n: IWorkflowNode, failTo?: string): IWorkflowGraph => ({
        nodes: [node('start', 'start'), n, node('other', 'agent', { agent_id: 'a' }), node('end', 'end')],
        edges: [edge('start', n.id), edge(n.id, 'other'), edge('other', 'end'), ...(failTo ? [edge(n.id, failTo, 'fail')] : [])],
    });
    const msgs = (g: IWorkflowGraph, kind?: 'item' | 'none' | 'sub_task' | 'repo') => validateWorkflowGraph(g, kind).map((e) => e.message);

    it('requires a fail edge on a condition and a parseable expression', () => {
        expect(msgs(wrap(node('c', 'condition', { expression: 'a == 1' })))).toContain('Needs a false (fail) connection');
        expect(msgs(wrap(node('c', 'condition', { expression: 'a == 1' }), 'other'))).toEqual([]);
        expect(msgs(wrap(node('c', 'condition', { expression: '== 3' }), 'other'))).toContain((parseConditionExpression('== 3') as { error: string }).error);
        expect(msgs(wrap(node('c', 'condition'), 'other'))).toHaveLength(1);
        expect(msgs(wrap(node('c', 'condition', { expression: 'a == 1' }), 'other')).length).toBe(0);
    });
    it('rejects a second fail edge on a condition', () => {
        const g = wrap(node('c', 'condition', { expression: 'a == 1' }), 'other');
        g.edges.push(edge('c', 'end', 'fail'));
        expect(msgs(g)).toContain('At most one fail connection');
    });
    it('checks foreach', () => {
        expect(msgs(wrap(node('f', 'foreach')))).toContain('Choose the loop workflow');
        expect(msgs(wrap(node('f', 'foreach', { sub_workflow_id: 'w' })), 'item')).toContain('Only project workflows can loop over repos');
        expect(msgs(wrap(node('f', 'foreach', { sub_workflow_id: 'w' })), 'none')).toEqual([]);
        expect(msgs(wrap(node('f', 'foreach', { sub_workflow_id: 'w' })))).toEqual([]);
        expect(msgs(wrap(node('f', 'foreach', { sub_workflow_id: 'w' }), 'other'))).toEqual([]);
        expect(msgs(wrap(node('f', 'foreach', { sub_workflow_id: 'w', repo_ids: ['r'], max_parallel: 3 })))).toEqual([]);
    });
    it('rejects max_parallel out of range in the schema', () => {
        const g = wrap(node('f', 'foreach', { sub_workflow_id: 'w', max_parallel: 0 }));
        expect(WorkflowGraphSchema.safeParse(g).success).toBe(false);
        expect(WorkflowGraphSchema.safeParse(wrap(node('f', 'foreach', { sub_workflow_id: 'w', max_parallel: 51 }))).success).toBe(false);
        expect(WorkflowGraphSchema.safeParse(wrap(node('f', 'foreach', { sub_workflow_id: 'w', max_parallel: 50 }))).success).toBe(true);
    });
    it('requires a label and config on http and extract', () => {
        expect(msgs(wrap(node('h', 'http', { http })))).toContain('Name this step: its label prefixes the variables it sets');
        expect(msgs(wrap(node('h', 'http', { label: 'build' })))).toContain('Fill in the HTTP request');
        expect(msgs(wrap(node('h', 'http', { http, label: 'build' }), 'other'))).toEqual([]);
        expect(msgs(wrap(node('e', 'extract', { extract })))).toContain('Name this step: its label prefixes the variables it sets');
        expect(msgs(wrap(node('e', 'extract', { label: 'x' })))).toContain('Fill in the extract settings');
        expect(msgs(wrap(node('e', 'extract', { extract, label: 'x' }), 'other'))).toEqual([]);
    });
    it('keeps the new fields on their own node types', () => {
        expect(msgs(wrap(node('a', 'agent', { agent_id: 'a', http })))).toContain('Only HTTP steps take a request');
        expect(msgs(wrap(node('a', 'agent', { agent_id: 'a', extract })))).toContain('Only Extract steps take extract settings');
        expect(msgs(wrap(node('a', 'agent', { agent_id: 'a', expression: 'a == 1' })))).toContain('Only Condition steps take an expression');
        expect(msgs(wrap(node('a', 'agent', { agent_id: 'a', repo_ids: ['r'] })))).toContain('Only For-each steps take repos or a parallel limit');
        expect(msgs(wrap(node('a', 'agent', { agent_id: 'a', max_parallel: 2 })))).toContain('Only For-each steps take repos or a parallel limit');
        expect(msgs(wrap(node('a', 'agent', { agent_id: 'a', result: 'skipped' })))).toContain('Only End steps take a result');
        expect(msgs(wrap(node('a', 'agent', { agent_id: 'a', label: 'x' })))).toContain('Only Sub-tasks, Script, HTTP, Extract and For-each steps take a label');
        expect(msgs(wrap(node('f', 'foreach', { sub_workflow_id: 'w', label: 'x' })))).toEqual([]);
    });
    it('foreach may take a sub-workflow; others may not', () => {
        expect(msgs(wrap(node('s', 'script', { sub_workflow_id: 'w' })))).toContain('Only Sub-tasks and For-each steps take a sub-workflow');
    });
    it('lets only agent, script, http, extract and foreach fail; owner still cannot', () => {
        expect(msgs(wrap(node('o', 'owner'), 'other'))).toContain('Only agent, script, HTTP, extract and for-each steps can have a fail connection');
    });
    it('accepts result skipped on End, in a repo workflow or when the kind is unknown', () => {
        const g = devGraph();
        g.nodes[3] = node('end', 'end', { result: 'skipped' });
        expect(msgs(g)).toEqual([]);
        expect(msgs(g, 'repo')).toEqual([]);
        expect(WorkflowGraphSchema.safeParse(g).success).toBe(true);
    });
    it('refuses a skipped End outside a repo workflow', () => {
        const g = devGraph();
        g.nodes[3] = node('end', 'end', { result: 'skipped' });
        for (const kind of ['item', 'none', 'sub_task'] as const) {
            expect(validateWorkflowGraph(g, kind)).toEqual([{ node_id: 'end', message: 'Only a repo workflow (run by a For-each step) can end as skipped' }]);
        }
    });
    it('refuses a secret in an HTTP URL', () => {
        const g = wrap(node('h', 'http', { http: { method: 'GET', url: 'https://x.test/?t={{secret:TOK}}' }, label: 'h' }), 'other');
        expect(msgs(g)).toEqual(['Secrets go in a header or the body, never the URL']);
        expect(msgs(wrap(node('h', 'http', { http: { method: 'GET', url: 'https://x.test/', headers: { a: '{{secret:TOK}}' } }, label: 'h' }), 'other'))).toEqual([]);
    });
    it('classifies a For-each child by its status and result', () => {
        expect(foreachChildState(undefined)).toBe('pending');
        expect(foreachChildState({ status: 'running', result: null })).toBe('running');
        expect(foreachChildState({ status: 'waiting_for_owner', result: null })).toBe('needs_attention');
        expect(foreachChildState({ status: 'error', result: null })).toBe('needs_attention');
        expect(foreachChildState({ status: 'completed', result: null })).toBe('completed');
        expect(foreachChildState({ status: 'completed', result: 'skipped' })).toBe('skipped');
        expect(foreachChildState({ status: 'cancelled', result: null })).toBe('cancelled');
        expect(FOREACH_CHILD_STATES).toEqual(['pending', 'running', 'needs_attention', 'completed', 'skipped', 'cancelled']);
    });
    it('schema accepts http and extract nodes and rejects a bad timeout', () => {
        expect(WorkflowGraphSchema.safeParse(wrap(node('h', 'http', { http: { ...http, timeout_s: 30, headers: { a: 'b' }, body: 'x', route_on_status: false, pick: { id: 'a.b' } }, label: 'h' }))).success).toBe(true);
        expect(WorkflowGraphSchema.safeParse(wrap(node('h', 'http', { http: { ...http, timeout_s: 301 }, label: 'h' }))).success).toBe(false);
        expect(WorkflowGraphSchema.safeParse(wrap(node('h', 'http', { http: { ...http, timeout_s: 0 }, label: 'h' }))).success).toBe(false);
        expect(WorkflowGraphSchema.safeParse(wrap(node('e', 'extract', { extract, label: 'e' }))).success).toBe(true);
        expect(WorkflowGraphSchema.safeParse(wrap(node('e', 'extract', { extract: { ...extract, var: '1bad' }, label: 'e' }))).success).toBe(false);
    });
    it('builds foreach, condition, http and extract steps', () => {
        expect(buildWorkflowGraph([{ foreach: 'wf-child' }]).nodes[1]).toMatchObject({ id: 'step-1', type: 'foreach', sub_workflow_id: 'wf-child' });
        const fe = buildWorkflowGraph([{ foreach: 'wf-child', repo_ids: ['r'], max_parallel: 2, on_fail: undefined }]).nodes[1];
        expect(fe).toMatchObject({ repo_ids: ['r'], max_parallel: 2 });
        const g = buildWorkflowGraph([{ script: 'x' }, { condition: 'a == 1', else_step: 0 }]);
        expect(g.nodes[2]).toMatchObject({ type: 'condition', expression: 'a == 1' });
        expect(g.edges.filter((e) => e.kind === 'fail')).toEqual([{ id: 'fail-step-2', source: 'step-2', target: 'step-1', kind: 'fail' }]);
        const h = buildWorkflowGraph([{ http, label: 'build', on_fail: 1 }, { extract, label: 'ex' }]);
        expect(h.nodes[1]).toMatchObject({ type: 'http', label: 'build', http });
        expect(h.nodes[2]).toMatchObject({ type: 'extract', label: 'ex', extract });
        expect(validateWorkflowGraph(h)).toEqual([]);
        expect(() => buildWorkflowGraph([{ condition: 'a == 1', else_step: 5 }])).toThrow(WorkflowStepsError);
        expect(() => buildWorkflowGraph([{ condition: 'a == 1', else_step: 0 }])).toThrow(WorkflowStepsError);
    });
    it('validates the new step shapes', () => {
        expect(WorkflowStepSchema.safeParse({ foreach: 'w', max_parallel: 0 }).success).toBe(false);
        expect(WorkflowStepSchema.safeParse({ condition: 'a == 1' }).success).toBe(false);
        expect(WorkflowStepSchema.safeParse({ condition: 'a == 1', else_step: 0 }).success).toBe(true);
        expect(WorkflowStepSchema.safeParse({ http, label: 'x' }).success).toBe(true);
        expect(WorkflowStepSchema.safeParse({ http }).success).toBe(false);
        expect(WorkflowStepSchema.safeParse({ extract, label: 'x', on_fail: 0 }).success).toBe(true);
    });
});
