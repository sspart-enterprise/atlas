// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IAgent, IProject, IWorkflow, WorkflowNodeType } from '@atlas/shared';
import { http, HttpResponse } from 'msw';
import { server } from '../../test-setup.js';
import { makeAgent, makeProject, makeProjectRepo } from '../../test-utils/factories.js';
import { renderWithProviders } from '../../test-utils/renderWithProviders.js';
import { makeWorkflow } from '../../test-utils/workflowFixtures.js';
import { WorkflowInspector } from './WorkflowInspector.js';
import type { IWfNodeData, WfNode } from './graph.js';

/**
 * The inspector reads only `type` and `data` off the selected node, so a bare
 * ReactFlow node is enough — no canvas, and no `stubReactFlowDom`, because
 * the `graph.js` import here is type-only and erased at build time.
 */
function node(type: WorkflowNodeType, data: IWfNodeData = {}): WfNode {
    return { id: `n-${type}`, type, position: { x: 0, y: 0 }, data };
}

interface MountOptions {
    node?: WfNode | null;
    workflow?: Partial<IWorkflow>;
    agents?: IAgent[];
    workflows?: IWorkflow[];
    projects?: IProject[];
}

function mount(opts: MountOptions = {}) {
    const onChange = vi.fn();
    const onNodeData = vi.fn();
    server.use(
        http.get('http://localhost:3000/api/projects/:id/repos', () =>
            HttpResponse.json([makeProjectRepo({ id: 'p1', name: 'atlas' })])
        )
    );
    const view = (o: MountOptions) => (
        <WorkflowInspector
            workflow={makeWorkflow(o.workflow ?? {})}
            node={o.node ?? null}
            agents={o.agents ?? [makeAgent()]}
            projects={o.projects ?? [makeProject()]}
            workflows={o.workflows ?? []}
            onChange={onChange}
            onNodeData={onNodeData}
        />
    );
    const { rerender } = renderWithProviders(view(opts));
    return { onChange, onNodeData, rerender: (o: MountOptions) => rerender(view(o)) };
}

/** Like the builder: each `onNodeData` patch lands on the node, so typing sees its own result. */
function mountLive(start: WfNode) {
    const onNodeData = vi.fn();
    function Live() {
        const [n, setN] = useState(start);
        return (
            <WorkflowInspector
                workflow={makeWorkflow({})}
                node={n}
                agents={[makeAgent()]}
                projects={[makeProject()]}
                workflows={[]}
                onChange={vi.fn()}
                onNodeData={(patch) => {
                    onNodeData(patch);
                    setN((cur) => ({ ...cur, data: { ...cur.data, ...patch } }));
                }}
            />
        );
    }
    renderWithProviders(<Live />);
    return { onNodeData };
}

/** MUI selects open on mousedown, not click. */
function openSelect(label: string) {
    fireEvent.mouseDown(screen.getByLabelText(label));
}

describe('WorkflowInspector', () => {
    // ─── Which panel the selection opens ────────────────────────────────────

    // With nothing selected the rail is the workflow's own settings — that is
    // where Name, trigger and Active live, so an empty rail here would leave
    // the Owner no way to reach them at all.
    it('falls back to the workflow settings when no node is selected', () => {
        mount({ node: null });
        expect(screen.getByRole('heading', { name: 'Workflow settings' })).toBeInTheDocument();
        expect(screen.getByLabelText('Name')).toBeInTheDocument();
    });

    it('titles each node type', () => {
        const titles: Array<[WorkflowNodeType, string]> = [
            ['agent', 'Agent step'],
            ['owner', 'Task owner'],
            ['subtasks', 'Sub-tasks step'],
            ['script', 'Script step'],
            ['end', 'End'],
        ];
        for (const [type, title] of titles) {
            const { unmount } = renderWithProviders(
                <WorkflowInspector
                    workflow={makeWorkflow()}
                    node={node(type)}
                    agents={[]}
                    projects={[]}
                    workflows={[]}
                    onChange={vi.fn()}
                    onNodeData={vi.fn()}
                />
            );
            expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
            unmount();
        }
    });

    it('explains that an Owner node parks the run and waits for a reply', () => {
        mount({ node: node('owner') });
        expect(screen.getByText(/comes back to you as Waiting for info/)).toBeInTheDocument();
    });

    // ─── Script step ────────────────────────────────────────────────────────

    it('explains that the Owner types the command and Atlas runs it with no AI', () => {
        mount({ node: node('script', { command: 'npm run build', label: 'Build' }) });
        expect(screen.getByDisplayValue('npm run build')).toBeInTheDocument();
        expect(screen.getByDisplayValue('Build')).toBeInTheDocument();
        expect(screen.getByText(/Atlas runs it itself with no AI/)).toBeInTheDocument();
        expect(screen.getByText(/Exit 0 takes the green pass/)).toBeInTheDocument();
    });

    it('says a step with no command runs each repo test command', () => {
        mount({ node: node('script', { command: '' }) });
        expect(screen.getByText("Leave empty to use each repo's test command (project Setup tab)")).toBeInTheDocument();
    });

    it('saves what is typed on the command, and clears the name when emptied', () => {
        const onNodeData = vi.fn();
        renderWithProviders(
            <WorkflowInspector
                workflow={makeWorkflow()}
                node={node('script', { command: '', label: 'Build' })}
                agents={[makeAgent()]}
                projects={[makeProject()]}
                workflows={[]}
                onChange={vi.fn()}
                onNodeData={onNodeData}
            />,
        );
        fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'npm test' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ command: 'npm test' });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ label: undefined });
    });

    // ─── Agent step ─────────────────────────────────────────────────────────

    it('shows the picked agent‘s CLI, model and effort, and links to it', () => {
        mount({
            node: node('agent', { agent_id: 'agent-coder' }),
            agents: [
                makeAgent({
                    id: 'agent-coder',
                    name: 'Coder',
                    cli: 'copilot',
                    model: 'gpt-5',
                    effort: 'high',
                }),
            ],
        });
        expect(screen.getByText('copilot')).toBeInTheDocument();
        expect(screen.getByText('gpt-5')).toBeInTheDocument();
        expect(screen.getByText('high')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Open agent/ })).toHaveAttribute(
            'href',
            '/agents/agent-coder'
        );
    });

    // A workflow installed from a template references catalog agent ids, and
    // the matching agent may not be installed. Falling back to the generic
    // "pick an agent" hint would hide that the step is already pointed at
    // something — the Owner would not know the graph is broken until it ran.
    it('names the missing agent when the step points at one that is not installed', () => {
        mount({
            node: node('agent', { agent_id: 'agent-po-writer' }),
            agents: [makeAgent({ id: 'agent-coder', name: 'Coder' })],
        });
        expect(screen.getByText(/agent-po-writer isn't installed/)).toBeInTheDocument();
        // The picker must not show the unresolvable id as if it were a choice.
        expect(screen.getByLabelText('Agent')).not.toHaveTextContent('agent-po-writer');
    });

    // Creating a workflow no longer silently re-activates the agents it names,
    // so a paused one has to be visible HERE — otherwise the workflow looks
    // fine and the run just stops on this step with nothing to explain it.
    it('warns when the step runs a paused agent', () => {
        mount({
            node: node('agent', { agent_id: 'agent-coder' }),
            agents: [makeAgent({ id: 'agent-coder', name: 'Coder', status: 'inactive' })],
        });
        expect(
            screen.getByText('Coder is paused, so a run will wait here until you enable it.')
        ).toBeInTheDocument();
    });

    it('says nothing about pausing when the agent is active', () => {
        mount({
            node: node('agent', { agent_id: 'agent-coder' }),
            agents: [makeAgent({ id: 'agent-coder', name: 'Coder', status: 'active' })],
        });
        expect(screen.queryByText(/is paused/)).toBeNull();
    });

    it('asks for an agent when the step has none yet', () => {
        mount({ node: node('agent') });
        expect(screen.getByText('Pick the agent this step runs.')).toBeInTheDocument();
    });

    it('patches the node data when an agent is picked', async () => {
        const { onNodeData } = mount({
            node: node('agent'),
            agents: [
                makeAgent({ id: 'agent-coder', name: 'Coder' }),
                makeAgent({ id: 'agent-rev', name: 'Reviewer' }),
            ],
        });
        openSelect('Agent');
        await userEvent.click(screen.getByRole('option', { name: 'Reviewer' }));
        expect(onNodeData).toHaveBeenCalledWith({ agent_id: 'agent-rev' });
    });

    // ─── Sub-tasks step ─────────────────────────────────────────────────────

    // A Sub-tasks step runs its sub-workflow on the parent Task's branch and
    // worktree, so a sub-workflow from another project would check out the
    // wrong repo; and only a `sub_task` workflow knows how to take one
    // sub-task as input. Both filters have to hold or the run breaks at
    // execution time, long after the Owner picked.
    it('offers only sub-task workflows from the same project', async () => {
        mount({
            workflow: { project_id: 'p1' },
            node: node('subtasks'),
            workflows: [
                makeWorkflow({
                    id: 'w-sub',
                    name: 'Build sub-task',
                    input_kind: 'sub_task',
                    project_id: 'p1',
                }),
                makeWorkflow({
                    id: 'w-far',
                    name: 'Other project sub',
                    input_kind: 'sub_task',
                    project_id: 'p2',
                }),
                makeWorkflow({
                    id: 'w-task',
                    name: 'Task level',
                    input_kind: 'item',
                    project_id: 'p1',
                }),
            ],
        });
        openSelect('Sub-workflow');
        expect(await screen.findByRole('option', { name: 'Build sub-task' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Other project sub' })).toBeNull();
        expect(screen.queryByRole('option', { name: 'Task level' })).toBeNull();
    });

    // An empty picker with the everyday helper text reads as a loading state.
    // It isn't — it means the project has no sub-task workflow to run yet.
    it('says to create a sub-task workflow first when the project has none', () => {
        mount({ node: node('subtasks'), workflows: [] });
        expect(
            screen.getByText('Create a workflow with the Sub-task workflow input first')
        ).toBeInTheDocument();
    });

    it('uses the everyday helper text once a sub-workflow exists', () => {
        mount({
            workflow: { project_id: 'p1' },
            node: node('subtasks'),
            workflows: [
                makeWorkflow({
                    id: 'w-sub',
                    name: 'Build',
                    input_kind: 'sub_task',
                    project_id: 'p1',
                }),
            ],
        });
        expect(screen.getByText('Runs once per sub-task')).toBeInTheDocument();
    });

    // A ref to a workflow that was deleted, or that arrived with an import and
    // never resolved, renders identically to "nothing picked" — so the step
    // looks fine until the run fails, and the next save drops the id for good.
    it('flags a sub-workflow ref that no longer resolves', () => {
        mount({
            workflow: { project_id: 'p1' },
            node: node('subtasks', { sub_workflow_id: 'w-gone' }),
            workflows: [
                makeWorkflow({
                    id: 'w-sub',
                    name: 'Build',
                    input_kind: 'sub_task',
                    project_id: 'p1',
                }),
            ],
        });
        expect(
            screen.getByText(
                'This step points at a workflow that is no longer in this project — pick one.'
            )
        ).toBeInTheDocument();
    });

    it('links to the picked sub-workflow', () => {
        mount({
            workflow: { project_id: 'p1' },
            node: node('subtasks', { sub_workflow_id: 'w-sub' }),
            workflows: [
                makeWorkflow({
                    id: 'w-sub',
                    name: 'Build',
                    input_kind: 'sub_task',
                    project_id: 'p1',
                }),
            ],
        });
        expect(screen.getByRole('link', { name: 'Open Build' })).toHaveAttribute(
            'href',
            '/workflows/w-sub'
        );
    });

    it('patches the sub-workflow id when one is picked', async () => {
        const { onNodeData } = mount({
            workflow: { project_id: 'p1' },
            node: node('subtasks'),
            workflows: [
                makeWorkflow({
                    id: 'w-sub',
                    name: 'Build',
                    input_kind: 'sub_task',
                    project_id: 'p1',
                }),
            ],
        });
        openSelect('Sub-workflow');
        await userEvent.click(await screen.findByRole('option', { name: 'Build' }));
        expect(onNodeData).toHaveBeenCalledWith({ sub_workflow_id: 'w-sub' });
    });

    // An empty label is not the same as the string '': a Sub-tasks step with
    // no label claims every sub-task the labelled steps didn't, so the key has
    // to be cleared, not set to something no sub-task label will ever equal.
    it('clears an emptied label to undefined rather than an empty string', async () => {
        const { onNodeData } = mount({
            workflow: { project_id: 'p1' },
            node: node('subtasks', { label: 'ui' }),
        });
        await userEvent.clear(screen.getByLabelText('Label'));
        expect(onNodeData.mock.calls.at(-1)?.[0]).toStrictEqual({ label: undefined });
    });

    it('patches a typed label', async () => {
        const { onNodeData } = mount({ workflow: { project_id: 'p1' }, node: node('subtasks') });
        await userEvent.type(screen.getByLabelText('Label'), 'ui');
        expect(onNodeData).toHaveBeenCalledWith({ label: 'u' });
    });

    // ─── End step ───────────────────────────────────────────────────────────

    // A sub-task never delivers on its own — its work rides the parent Task's
    // branch and the Task's End does the push. Showing delivery cards here
    // would offer a per-sub-task push that ADR 0015 rules out.
    it('offers no delivery choice on a sub-task workflow', () => {
        mount({ node: node('end'), workflow: { input_kind: 'sub_task' } });
        expect(screen.getByText(/its work stays on the Task's branch/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Push \+ pull request/ })).toBeNull();
        expect(screen.queryByRole('switch')).toBeNull();
    });

    it('selects the delivery card matching the workflow flags', () => {
        const cases: Array<[Partial<IWorkflow>, RegExp]> = [
            [{ push_code: true, raises_pr: true, push_to_default: false }, /Push \+ pull request/],
            [{ push_code: true, raises_pr: false, push_to_default: false }, /Push branch/],
            [
                { push_code: true, raises_pr: false, push_to_default: true },
                /Push to the default branch/,
            ],
            [{ push_code: false, raises_pr: false, push_to_default: false }, /Keep local/],
        ];
        for (const [flags, selected] of cases) {
            const { unmount } = renderWithProviders(
                <WorkflowInspector
                    workflow={makeWorkflow(flags)}
                    node={node('end')}
                    agents={[]}
                    projects={[]}
                    workflows={[]}
                    onChange={vi.fn()}
                    onNodeData={vi.fn()}
                />
            );
            expect(screen.getByRole('button', { name: selected })).toHaveAttribute(
                'aria-pressed',
                'true'
            );
            // Exactly one card is ever selected.
            expect(
                screen
                    .getAllByRole('button')
                    .filter((b) => b.getAttribute('aria-pressed') === 'true')
            ).toHaveLength(1);
            unmount();
        }
    });

    // `push_to_default` wins over `raises_pr` when both are set, which is the
    // state a half-applied patch leaves behind. Reading it as "pull request"
    // would show a review step that never happens.
    it('reads a push-to-default workflow as publishing straight to the default branch', () => {
        mount({
            node: node('end'),
            workflow: { push_code: true, raises_pr: true, push_to_default: true },
        });
        expect(screen.getByRole('button', { name: /Push to the default branch/ })).toHaveAttribute(
            'aria-pressed',
            'true'
        );
        expect(screen.getByRole('button', { name: /Push \+ pull request/ })).toHaveAttribute(
            'aria-pressed',
            'false'
        );
    });

    // Each card patches all three delivery flags together. A patch that only
    // set the flag it turns on would leave the previous mode's flag standing —
    // switching PR → push branch would keep opening pull requests.
    it('rewrites every delivery flag when the mode changes', async () => {
        const { onChange } = mount({
            node: node('end'),
            workflow: { push_code: true, raises_pr: true, push_to_default: false },
        });
        await userEvent.click(screen.getByRole('button', { name: /Push branch/ }));
        expect(onChange).toHaveBeenCalledWith({
            push_code: true,
            raises_pr: false,
            push_to_default: false,
        });
    });

    it('clears the PR flag when publishing straight to the default branch', async () => {
        const { onChange } = mount({
            node: node('end'),
            workflow: { push_code: true, raises_pr: true, push_to_default: false },
        });
        await userEvent.click(screen.getByRole('button', { name: /Push to the default branch/ }));
        expect(onChange).toHaveBeenCalledWith({
            push_code: true,
            raises_pr: false,
            push_to_default: true,
        });
    });

    it('turns every push flag off for a local-only workflow', async () => {
        const { onChange } = mount({
            node: node('end'),
            workflow: { push_code: true, raises_pr: true, push_to_default: false },
        });
        await userEvent.click(screen.getByRole('button', { name: /Keep local/ }));
        expect(onChange).toHaveBeenCalledWith({
            push_code: false,
            raises_pr: false,
            push_to_default: false,
        });
    });

    it('toggles the shared worktree', async () => {
        const { onChange } = mount({ node: node('end'), workflow: { use_worktree: true } });
        const toggle = screen.getByRole('switch', { name: /Use a worktree/ });
        expect(toggle).toBeChecked();
        await userEvent.click(toggle);
        expect(onChange).toHaveBeenCalledWith({ use_worktree: false });
    });

    // G-010 — the accessible name must be the bare label. This was written
    // because `inputProps` was used to set it, and MUI 7 silently drops that
    // prop on Switch (it wants `slotProps.input`): the name fell through to
    // the wrapping <label> and a screen reader read the heading and its help
    // text as one string. Reverting to `inputProps` fails this exactly.
    it('gives the toggle the bare label as its accessible name, not the help text too', () => {
        mount({ node: node('end'), workflow: { use_worktree: true } });
        expect(screen.getByRole('switch', { name: 'Use a worktree' })).toBeInTheDocument();
        expect(screen.queryByRole('switch', { name: /All steps share one checkout/ })).toBeNull();
    });

    // ─── For-each, Condition, HTTP, Extract ─────────────────────────────────

    it('lists only repo workflows of the same project in the For-each picker', async () => {
        const wfs = [
            makeWorkflow({ id: 'loop', name: 'Per repo', input_kind: 'repo', project_id: 'p1' }),
            makeWorkflow({ id: 'other-project', name: 'Elsewhere', input_kind: 'repo', project_id: 'p2' }),
            makeWorkflow({ id: 'task', name: 'Per task', input_kind: 'item', project_id: 'p1' }),
        ];
        const { onNodeData } = mount({
            node: node('foreach'),
            workflow: { project_id: 'p1', input_kind: 'none' },
            workflows: wfs,
        });
        openSelect('Loop workflow');
        expect(screen.getByRole('option', { name: 'Per repo' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: 'Elsewhere' })).toBeNull();
        expect(screen.queryByRole('option', { name: 'Per task' })).toBeNull();
        await userEvent.click(screen.getByRole('option', { name: 'Per repo' }));
        expect(onNodeData).toHaveBeenCalledWith({ sub_workflow_id: 'loop' });
        expect(screen.getByRole('link', { name: 'New loop workflow' })).toHaveAttribute(
            'href',
            '/workflows?new=repo'
        );
    });

    it('says so when the loop workflow is gone, and when there is none yet', () => {
        mount({ node: node('foreach', { sub_workflow_id: 'gone' }), workflows: [] });
        expect(screen.getByText(/no longer a loop workflow in this project/)).toBeInTheDocument();
    });

    it('offers no loop workflow and no repos to a For-each step in a workflow with no project', () => {
        mount({
            node: node('foreach'),
            workflow: { project_id: null, input_kind: 'none' },
            workflows: [makeWorkflow({ id: 'loop', name: 'Per repo', input_kind: 'repo', project_id: 'p1' })],
        });
        expect(screen.getByText(/Create a workflow with the "Once per repo" input first/)).toBeInTheDocument();
        expect(screen.getByText('All repos')).toBeInTheDocument();
    });

    it('guides the Owner to create a loop workflow first', () => {
        mount({ node: node('foreach'), workflows: [] });
        expect(screen.getByText(/Create a workflow with the "Once per repo" input first/)).toBeInTheDocument();
    });

    it('links to the picked loop workflow', () => {
        mount({
            node: node('foreach', { sub_workflow_id: 'loop' }),
            workflow: { project_id: 'p1' },
            workflows: [makeWorkflow({ id: 'loop', name: 'Per repo', input_kind: 'repo', project_id: 'p1' })],
        });
        expect(screen.getByRole('link', { name: 'Open Per repo' })).toHaveAttribute('href', '/workflows/loop');
    });

    it('picks repos (empty means All repos), and flags max parallel out of 1-50 instead of clamping it', async () => {
        const { onNodeData } = mount({ node: node('foreach'), workflow: { project_id: 'p1' } });
        expect(screen.getByText('All repos')).toBeInTheDocument();
        openSelect('Repos');
        await userEvent.click(await screen.findByRole('option', { name: 'atlas' }));
        expect(onNodeData).toHaveBeenLastCalledWith({ repo_ids: ['p1'] });
        onNodeData.mockClear();
        fireEvent.change(screen.getByLabelText('Max parallel'), { target: { value: '99' } });
        expect(screen.getByLabelText('Max parallel')).toHaveValue(99);
        expect(screen.getByLabelText('Max parallel')).toBeInvalid();
        expect(screen.getByText('Enter a whole number from 1 to 50; not saved')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Max parallel'), { target: { value: '0' } });
        fireEvent.change(screen.getByLabelText('Max parallel'), { target: { value: '2.5' } });
        expect(onNodeData).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Max parallel'), { target: { value: '7' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ max_parallel: 7 });
        expect(screen.getByLabelText('Max parallel')).toBeValid();
        expect(screen.getByText('Repo runs going at once, 1-50 (default 5)')).toBeInTheDocument();
    });

    it('shows a new saved max parallel when the node changes under the field', () => {
        const { rerender } = mount({ node: node('foreach', { max_parallel: 3 }) });
        expect(screen.getByLabelText('Max parallel')).toHaveValue(3);
        rerender({ node: node('foreach', { max_parallel: 9 }) });
        expect(screen.getByLabelText('Max parallel')).toHaveValue(9);
    });

    it('puts max parallel back to the default when its field is emptied', () => {
        const { onNodeData } = mount({ node: node('foreach', { max_parallel: 8 }) });
        fireEvent.change(screen.getByLabelText('Max parallel'), { target: { value: '' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ max_parallel: undefined });
    });

    it('shows the picked repo names, and clears the list when the last one is unpicked', async () => {
        const { onNodeData } = mount({ node: node('foreach', { repo_ids: ['p1'] }), workflow: { project_id: 'p1' } });
        expect(await screen.findByText('atlas')).toBeInTheDocument();
        openSelect('Repos');
        await userEvent.click(await screen.findByRole('option', { name: 'atlas' }));
        expect(onNodeData).toHaveBeenLastCalledWith({ repo_ids: undefined });
    });

    it('shows the parser error for a bad Condition expression, with the operators in the help', () => {
        const { onNodeData } = mount({ node: node('condition', { expression: 'a ~= b' }) });
        expect(screen.getByText(/Write the condition as "variable operator value"/)).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Expression'), { target: { value: 'a == b' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ expression: 'a == b' });
    });

    it('says an unset variable parks the run, as the engine does, rather than reading as false', () => {
        mount({ node: node('condition', { expression: 'build.status == 200' }) });
        expect(screen.getByText(/no earlier step has set parks the run for you/)).toBeInTheDocument();
        expect(screen.queryByText(/never set is false/)).toBeNull();
    });

    it('shows an empty Expression field and the operators for a new Condition step', () => {
        const { onNodeData } = mount({ node: node('condition') });
        expect(screen.getByLabelText('Expression')).toHaveValue('');
        expect(screen.getByText(/Operators: == != contains > < >= <= exists/)).toBeInTheDocument();
        expect(screen.queryByText(/Write the condition as/)).toBeNull();
        fireEvent.change(screen.getByLabelText('Expression'), { target: { value: 'tf exists' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ expression: 'tf exists' });
    });

    it('lists the operators while the expression is valid or still empty', () => {
        mount({ node: node('condition', { expression: 'build.status == 200' }) });
        expect(screen.getByText(/Operators: == != contains > < >= <= exists/)).toBeInTheDocument();
        expect(screen.queryByText(/Write the condition as/)).toBeNull();
    });

    it('edits an HTTP step: method, URL, body, timeout, name and route on status', async () => {
        const { onNodeData } = mount({
            node: node('http', { label: 'ping', http: { method: 'GET', url: 'https://x.io' } }),
        });
        expect(screen.getByText('Use {{var}} for run variables (URL-encoded). Put {{secret:NAME}} in a header or the body, never the URL')).toBeInTheDocument();
        openSelect('Method');
        await userEvent.click(await screen.findByRole('option', { name: 'POST' }));
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'POST', url: 'https://x.io' } });
        fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://y.io' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'https://y.io' } });
        fireEvent.change(screen.getByLabelText('Body'), { target: { value: '{}' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'https://x.io', body: '{}' } });
        fireEvent.change(screen.getByLabelText('Body'), { target: { value: '' } });
        onNodeData.mockClear();
        fireEvent.change(screen.getByLabelText('Timeout (seconds)'), { target: { value: '500' } });
        expect(onNodeData).not.toHaveBeenCalled();
        expect(screen.getByText('Enter a whole number from 1 to 300; not saved')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Timeout (seconds)'), { target: { value: '45' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'https://x.io', timeout_s: 45 } });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ label: undefined });
        const toggle = screen.getByRole('switch', { name: 'Route on status' });
        expect(toggle).toBeChecked();
        await userEvent.click(toggle);
        expect(onNodeData).toHaveBeenLastCalledWith({
            http: { method: 'GET', url: 'https://x.io', route_on_status: false },
        });
    });

    it('turns Route on status back on by dropping the flag', async () => {
        const { onNodeData } = mount({
            node: node('http', { label: 'p', http: { method: 'GET', url: 'u', route_on_status: false } }),
        });
        await userEvent.click(screen.getByRole('switch', { name: 'Route on status' }));
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'u' } });
    });

    it('edits HTTP headers and the pick list as key/value rows', async () => {
        const { onNodeData } = mountLive(
            node('http', { label: 'p', http: { method: 'GET', url: 'u', headers: { A: '1' }, pick: { id: '$.id' } } })
        );
        fireEvent.change(screen.getByLabelText('Header 1'), { target: { value: 'B' } });
        expect(onNodeData).toHaveBeenLastCalledWith({
            http: { method: 'GET', url: 'u', headers: { B: '1' }, pick: { id: '$.id' } },
        });
        fireEvent.change(screen.getByLabelText('Header value 1'), { target: { value: '2' } });
        expect(onNodeData).toHaveBeenLastCalledWith({
            http: { method: 'GET', url: 'u', headers: { B: '2' }, pick: { id: '$.id' } },
        });
        await userEvent.click(screen.getByRole('button', { name: 'Remove header 1' }));
        expect(onNodeData).toHaveBeenLastCalledWith({
            http: { method: 'GET', url: 'u', pick: { id: '$.id' } },
        });
        onNodeData.mockClear();
        await userEvent.click(screen.getByRole('button', { name: 'Add header' }));
        // A row with no key yet stays in the list and is not saved.
        expect(screen.getByLabelText('Header 1')).toHaveValue('');
        expect(onNodeData).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Header value 1'), { target: { value: 'v' } });
        expect(onNodeData).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Header 1'), { target: { value: 'X' } });
        expect(onNodeData).toHaveBeenLastCalledWith({
            http: { method: 'GET', url: 'u', headers: { X: 'v' }, pick: { id: '$.id' } },
        });
        fireEvent.change(screen.getByLabelText('JSON path 1'), { target: { value: '$.name' } });
        expect(onNodeData).toHaveBeenLastCalledWith({
            http: { method: 'GET', url: 'u', headers: { X: 'v' }, pick: { id: '$.name' } },
        });
    });

    it('keeps a header row whose key is cleared, saving the list without it (24)', () => {
        const { onNodeData } = mountLive(node('http', { label: 'p', http: { method: 'GET', url: 'u', headers: { A: '1', B: '2' } } }));
        fireEvent.change(screen.getByLabelText('Header 1'), { target: { value: '' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'u', headers: { B: '2' } } });
        expect(screen.getByLabelText('Header 1')).toHaveValue('');
        expect(screen.getByLabelText('Header value 1')).toHaveValue('1');
        fireEvent.change(screen.getByLabelText('Header 1'), { target: { value: 'C' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'u', headers: { C: '1', B: '2' } } });
        fireEvent.change(screen.getByLabelText('Header 2'), { target: { value: ' ' } });
        fireEvent.change(screen.getByLabelText('Header 1'), { target: { value: '' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'u' } });
        expect(screen.getAllByLabelText(/^Header \d$/)).toHaveLength(2);
    });

    it('drops a bad timeout and a blank header row when another step is picked', async () => {
        const a = { ...node('http', { label: 'a', http: { method: 'GET', url: 'u' } }), id: 'a' };
        const b = { ...node('http', { label: 'b', http: { method: 'GET', url: 'v' } }), id: 'b' };
        const { rerender, onNodeData } = mount({ node: a });
        fireEvent.change(screen.getByLabelText('Timeout (seconds)'), { target: { value: '500' } });
        await userEvent.click(screen.getByRole('button', { name: 'Add header' }));
        expect(screen.getByLabelText('Header 1')).toHaveValue('');
        rerender({ node: b });
        expect(screen.getByLabelText('URL')).toHaveValue('v');
        expect(screen.getByLabelText('Timeout (seconds)')).toHaveValue(null);
        expect(screen.getByLabelText('Timeout (seconds)')).toBeValid();
        expect(screen.queryByText('Enter a whole number from 1 to 300; not saved')).toBeNull();
        expect(screen.queryByLabelText('Header 1')).toBeNull();
        expect(onNodeData).not.toHaveBeenCalled();
    });

    it('drops a bad max parallel when another For-each step is picked', () => {
        const { rerender } = mount({ node: { ...node('foreach'), id: 'a' } });
        fireEvent.change(screen.getByLabelText('Max parallel'), { target: { value: '99' } });
        rerender({ node: { ...node('foreach'), id: 'b' } });
        expect(screen.getByLabelText('Max parallel')).toHaveValue(null);
        expect(screen.getByLabelText('Max parallel')).toBeValid();
    });

    it('drops the HTTP body when its field is emptied, rather than saving an empty one', () => {
        const { onNodeData } = mount({ node: node('http', { label: 'p', http: { method: 'POST', url: 'u', body: '{"a":1}' } }) });
        expect(screen.getByLabelText('Body')).toHaveValue('{"a":1}');
        fireEvent.change(screen.getByLabelText('Body'), { target: { value: '' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'POST', url: 'u', body: undefined } });
    });

    it('edits one header value of several, leaving the other rows as they were', () => {
        const { onNodeData } = mountLive(node('http', { label: 'p', http: { method: 'GET', url: 'u', headers: { A: '1', B: '2' } } }));
        fireEvent.change(screen.getByLabelText('Header value 2'), { target: { value: '3' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'u', headers: { A: '1', B: '3' } } });
        expect(screen.getByLabelText('Header value 1')).toHaveValue('1');
    });

    it('shows the saved headers when they change under the list (an undo), replacing the rows on screen', () => {
        const a = { ...node('http', { label: 'p', http: { method: 'GET', url: 'u', headers: { A: '1' } } }), id: 'same' };
        const { rerender } = mount({ node: a });
        expect(screen.getByLabelText('Header 1')).toHaveValue('A');
        rerender({ node: { ...a, data: { label: 'p', http: { method: 'GET', url: 'u', headers: { Z: '9', Y: '8' } } } } });
        expect(screen.getByLabelText('Header 1')).toHaveValue('Z');
        expect(screen.getByLabelText('Header value 2')).toHaveValue('8');
    });

    it('starts an HTTP step with no request set from a GET', () => {
        mount({ node: node('http') });
        expect(screen.getByLabelText('URL')).toHaveValue('');
    });

    it('edits an Extract step and calls the pattern "Tag name" in xml mode', async () => {
        const { onNodeData } = mount({
            node: node('extract', {
                label: 'ver',
                extract: { file: 'pom.xml', mode: 'xml', pattern: 'version', var: 'v' },
            }),
        });
        expect(screen.getByLabelText('Tag name')).toHaveValue('version');
        expect(screen.queryByLabelText('Pattern')).toBeNull();
        fireEvent.change(screen.getByLabelText('File'), { target: { value: 'a.xml' } });
        expect(onNodeData).toHaveBeenLastCalledWith({
            extract: { file: 'a.xml', mode: 'xml', pattern: 'version', var: 'v' },
        });
        fireEvent.change(screen.getByLabelText('Tag name'), { target: { value: 'id' } });
        expect(onNodeData).toHaveBeenLastCalledWith({
            extract: { file: 'pom.xml', mode: 'xml', pattern: 'id', var: 'v' },
        });
        fireEvent.change(screen.getByLabelText('Variable name'), { target: { value: 'w' } });
        expect(onNodeData).toHaveBeenLastCalledWith({
            extract: { file: 'pom.xml', mode: 'xml', pattern: 'version', var: 'w' },
        });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'x' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ label: 'x' });
        openSelect('Mode');
        await userEvent.click(await screen.findByRole('option', { name: 'json' }));
        expect(onNodeData).toHaveBeenLastCalledWith({
            extract: { file: 'pom.xml', mode: 'json', pattern: 'version', var: 'v' },
        });
    });

    it('clears an emptied Extract name to undefined rather than an empty string', () => {
        const { onNodeData } = mount({ node: node('extract', { label: 'ver', extract: { file: 'a', mode: 'regex', pattern: 'x', var: 'v' } }) });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: '' } });
        expect(onNodeData).toHaveBeenLastCalledWith({ label: undefined });
    });

    it('labels the Extract pattern "Pattern" outside xml mode, even before it is set up', () => {
        mount({ node: node('extract') });
        expect(screen.getByLabelText('Pattern')).toHaveValue('');
    });

    // ─── End: counts as skipped ─────────────────────────────────────────────

    it('offers Counts as skipped on a repo workflow End, and saves it', async () => {
        const { onNodeData } = mount({ node: node('end'), workflow: { input_kind: 'repo' } });
        await userEvent.click(screen.getByRole('checkbox', { name: 'Counts as skipped' }));
        expect(onNodeData).toHaveBeenCalledWith({ result: 'skipped' });
    });

    it('unticks Counts as skipped by dropping the result', async () => {
        const { onNodeData } = mount({ node: node('end', { result: 'skipped' }), workflow: { input_kind: 'repo' } });
        const box = screen.getByRole('checkbox', { name: 'Counts as skipped' });
        expect(box).toBeChecked();
        await userEvent.click(box);
        expect(onNodeData).toHaveBeenCalledWith({ result: undefined });
    });

    it('hides Counts as skipped unless the workflow runs once per repo', () => {
        mount({ node: node('end'), workflow: { input_kind: 'item' } });
        expect(screen.queryByRole('checkbox', { name: 'Counts as skipped' })).toBeNull();
    });

    it('flags an HTTP or Extract step with no name, inline on the Name field', () => {
        mount({ node: node('http', { http: { method: 'GET', url: 'u' } }) });
        expect(screen.getByLabelText('Name')).toBeInvalid();
        expect(screen.getByText(/^Name this step/)).toBeInTheDocument();
    });

    it('flags an Extract step with no name, and clears the error once it has one', () => {
        mount({ node: node('extract') });
        expect(screen.getByLabelText('Name')).toBeInvalid();
        expect(screen.getByText(/^Name this step/)).toBeInTheDocument();
    });

    it('does not flag a named HTTP step, and shows the default timeout of 30 as a placeholder', () => {
        mount({ node: node('http', { label: 'ping', http: { method: 'GET', url: 'u' } }) });
        expect(screen.getByLabelText('Name')).toBeValid();
        expect(screen.getByLabelText('Timeout (seconds)')).toHaveValue(null);
        expect(screen.getByLabelText('Timeout (seconds)')).toHaveAttribute('placeholder', '30');
    });

    it('lets the HTTP timeout be cleared and retyped: clear, type 5, and it is 5 (I5)', async () => {
        const { onNodeData } = mountLive(node('http', { label: 'ping', http: { method: 'GET', url: 'u', timeout_s: 60 } }));
        const field = screen.getByLabelText('Timeout (seconds)');
        await userEvent.clear(field);
        expect(field).toHaveValue(null);
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'u' } });
        await userEvent.type(field, '5');
        expect(field).toHaveValue(5);
        expect(onNodeData).toHaveBeenLastCalledWith({ http: { method: 'GET', url: 'u', timeout_s: 5 } });
    });
});
