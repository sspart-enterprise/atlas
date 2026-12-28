import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import Link from '@mui/material/Link';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Button from '@mui/material/Button';
import {
    CONDITION_OPS,
    WORKFLOW_EXTRACT_MODES,
    WORKFLOW_HTTP_METHODS,
    parseConditionExpression,
    type IProject,
    type IWorkflow,
    type IWorkflowExtract,
    type IWorkflowHttp,
} from '@atlas/shared';
import { useProjectRepos } from '../../hooks/useProjectRepos.js';
import { SelectableCard } from '../../components/SchedulePresetFields.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { SectionLabel, StartInspector } from './StartInspector.js';
import type { IWfNodeData, WfNode } from './graph.js';
import type { AgentSummary } from '../../api/types.js';

interface Props {
    workflow: IWorkflow;
    node: WfNode | null;
    agents: AgentSummary[];
    projects: IProject[];
    workflows: IWorkflow[];
    onChange: (patch: Partial<IWorkflow>) => void;
    onNodeData: (patch: IWfNodeData) => void;
}

const TITLES = {
    start: 'Workflow settings',
    agent: 'Agent step',
    owner: 'Task owner',
    subtasks: 'Sub-tasks step',
    script: 'Script step',
    foreach: 'For-each step',
    condition: 'Condition step',
    http: 'HTTP step',
    extract: 'Extract step',
    end: 'End',
} as const;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, py: 0.75 }}>
            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>{label}</Typography>
            <Typography
                sx={{
                    fontSize: 12.5,
                    color: COLOR.text.primary,
                    fontFamily: font.mono,
                    textAlign: 'right',
                }}
            >
                {children}
            </Typography>
        </Box>
    );
}

function ToggleRow({
    label,
    sub,
    checked,
    onChange,
}: {
    label: string;
    sub: string;
    checked: boolean;
    onChange: (v: boolean) => void;
}) {
    return (
        <Box
            component="label"
            sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                py: 0.75,
                cursor: 'pointer',
                borderBottom: `1px solid ${COLOR.border.base}`,
            }}
        >
            <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontSize: 13, fontWeight: 600, color: COLOR.text.primary }}>
                    {label}
                </Typography>
                <Typography sx={{ fontSize: 11, color: COLOR.text.secondary }}>{sub}</Typography>
            </Box>
            {/* G-010 — MUI 7 dropped `inputProps` on Switch; it is silently
                ignored and the aria-label never reaches the input. Without
                `slotProps.input` the accessible name falls through to the
                wrapping label, so a screen reader reads the heading AND the
                sub-text as one string. TextField still honours `inputProps`
                in v7, which is why this was the only Switch affected. */}
            <Switch
                checked={checked}
                onChange={(_, v) => onChange(v)}
                slotProps={{ input: { 'aria-label': label } }}
            />
        </Box>
    );
}

function Explain({ children }: { children: React.ReactNode }) {
    return (
        <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, lineHeight: 1.6 }}>
            {children}
        </Typography>
    );
}

function AgentPanel({
    node,
    agents,
    onNodeData,
}: Pick<Props, 'agents' | 'onNodeData'> & { node: WfNode }) {
    const agent = agents.find((a) => a.id === node.data.agent_id);
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <TextField
                select
                label="Agent"
                size="small"
                value={agent ? agent.id : ''}
                onChange={(e) => onNodeData({ agent_id: e.target.value })}
                fullWidth
            >
                {agents.map((a) => (
                    <MenuItem key={a.id} value={a.id}>
                        {a.name}
                    </MenuItem>
                ))}
            </TextField>
            {/* A paused agent is not a broken step — it is a step that will
                park the run with no explanation. Creating a workflow no longer
                silently re-activates the agents it names (that overrode a
                decision the Owner made on purpose), so this is where they find
                out, on every path: template, import, or hand-built. */}
            {agent && agent.status !== 'active' && (
                <Explain>
                    {agent.name} is paused, so a run will wait here until you enable it.
                </Explain>
            )}
            {agent ? (
                <Box>
                    <Row label="CLI">{agent.cli}</Row>
                    <Row label="Model">{agent.model}</Row>
                    <Row label="Effort">{agent.effort}</Row>
                    <Link component={RouterLink} to={`/agents/${agent.id}`} sx={{ fontSize: 13 }}>
                        Open agent — prompt, memory, checklists
                    </Link>
                </Box>
            ) : (
                <Explain>
                    {node.data.agent_id
                        ? `${node.data.agent_id} isn't installed. Pick an installed agent.`
                        : 'Pick the agent this step runs.'}
                </Explain>
            )}
            <Explain>
                Done takes the green <Box component="strong">pass</Box> connection. A failure — a
                reviewer rejects the work or a required checklist item is missed — takes the red{' '}
                <Box component="strong">fail</Box> connection to the agent that fixes it; with no
                fail connection it comes to you. Errors and questions always come to you as Waiting
                for info.
            </Explain>
        </Box>
    );
}

function ScriptPanel({ node, onNodeData }: Pick<Props, 'onNodeData'> & { node: WfNode }) {
    const empty = (node.data.command ?? '').trim() === '';
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <TextField
                size="small"
                label="Name"
                value={node.data.label ?? ''}
                onChange={(e) => onNodeData({ label: e.target.value || undefined })}
                helperText="Shown on the run page and in the output file's name"
                fullWidth
            />
            <TextField
                size="small"
                label="Command"
                multiline
                minRows={2}
                maxRows={10}
                value={node.data.command ?? ''}
                onChange={(e) => onNodeData({ command: e.target.value })}
                helperText={
                    empty
                        ? "Leave empty to use each repo's test command (project Setup tab)"
                        : 'Runs in each repo of the Task, in its checkout'
                }
                fullWidth
            />
            <Explain>
                You type the command, and Atlas runs it itself with no AI. Exit 0 takes the green
                pass connection. Any other exit takes the red fail connection to the fixer, who
                reads the full output in <Box component="code">.atlas/checks/</Box>. A step with no
                command runs each repo&apos;s declared test command; when no repo declares one, it
                parks the run instead of passing.
            </Explain>
        </Box>
    );
}

function SubtasksPanel({
    workflow,
    node,
    workflows,
    onNodeData,
}: Pick<Props, 'workflow' | 'workflows' | 'onNodeData'> & { node: WfNode }) {
    const subs = workflows.filter(
        (w) => w.input_kind === 'sub_task' && w.project_id === workflow.project_id
    );
    const picked = subs.find((w) => w.id === node.data.sub_workflow_id);
    // A ref that names a workflow this project no longer has is NOT the same as
    // no ref: rendering it as "nothing selected" hides a broken step and the
    // next save silently drops the id. Say so, and keep the run-time error
    // ("Workflow <id> does not exist") in sight of whoever can fix it.
    const dangling = node.data.sub_workflow_id != null && !picked;
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <TextField
                select
                label="Sub-workflow"
                size="small"
                error={dangling}
                value={picked ? picked.id : ''}
                onChange={(e) => onNodeData({ sub_workflow_id: e.target.value || undefined })}
                helperText={
                    dangling
                        ? 'This step points at a workflow that is no longer in this project — pick one.'
                        : subs.length === 0
                          ? 'Create a workflow with the Sub-task workflow input first'
                          : 'Runs once per sub-task'
                }
                fullWidth
            >
                {subs.map((w) => (
                    <MenuItem key={w.id} value={w.id}>
                        {w.name}
                    </MenuItem>
                ))}
            </TextField>
            <TextField
                label="Label"
                size="small"
                value={node.data.label ?? ''}
                onChange={(e) => onNodeData({ label: e.target.value || undefined })}
                helperText="Only sub-tasks with this label. Empty: every sub-task no other Sub-tasks step claims"
                slotProps={{ htmlInput: { maxLength: 40 } }}
                fullWidth
            />
            {picked && (
                <Link component={RouterLink} to={`/workflows/${picked.id}`} sx={{ fontSize: 13 }}>
                    Open {picked.name}
                </Link>
            )}
            <Explain>
                The run works this Task&apos;s open sub-tasks one at a time, oldest first, on the
                Task&apos;s own branch — each through the sub-workflow — then follows the pass
                connection. A sub-task that needs you pauses the whole Task until you reply on
                either one.
            </Explain>
        </Box>
    );
}

const NAME_ERROR = 'Name this step: its label prefixes the variables it sets';
const nameMissing = (node: WfNode) => (node.data.label ?? '').trim() === '';

/** What a bounded number field holds: blank (the default), a whole number in [min, max], or nothing valid yet. */
function parseBounded(raw: string, min: number, max: number): { ok: true; value: number | undefined } | { ok: false } {
    if (raw.trim() === '') return { ok: true, value: undefined };
    const n = Number(raw);
    return Number.isInteger(n) && n >= min && n <= max ? { ok: true, value: n } : { ok: false };
}

/**
 * A number field bounded to [min, max]. Blank saves `undefined` (the default).
 * A value out of range, or not a whole number, stays in the field with an
 * inline error and is not saved, rather than being silently clamped.
 */
function BoundedNumberField({
    label,
    value,
    min,
    max,
    helperText,
    placeholder,
    onValue,
}: {
    label: string;
    value: number | undefined;
    min: number;
    max: number;
    helperText: string;
    placeholder?: string;
    onValue: (next: number | undefined) => void;
}) {
    const [raw, setRaw] = useState(value === undefined ? '' : String(value));
    const [seen, setSeen] = useState(value);
    // The saved value changed under the field (another node, an undo): show it.
    if (value !== seen) {
        setSeen(value);
        setRaw(value === undefined ? '' : String(value));
    }
    const invalid = !parseBounded(raw, min, max).ok;
    return (
        <TextField
            label={label}
            size="small"
            type="number"
            value={raw}
            placeholder={placeholder}
            onChange={(e) => {
                setRaw(e.target.value);
                const parsed = parseBounded(e.target.value, min, max);
                if (parsed.ok) onValue(parsed.value);
            }}
            error={invalid}
            helperText={invalid ? `Enter a whole number from ${min} to ${max}; not saved` : helperText}
            slotProps={{ htmlInput: { min, max }, ...(placeholder ? { inputLabel: { shrink: true } } : {}) }}
            fullWidth
        />
    );
}

function ForeachPanel({
    workflow,
    node,
    workflows,
    onNodeData,
}: Pick<Props, 'workflow' | 'workflows' | 'onNodeData'> & { node: WfNode }) {
    const loops = workflows.filter(
        (w) => w.input_kind === 'repo' && w.project_id === workflow.project_id
    );
    const picked = loops.find((w) => w.id === node.data.sub_workflow_id);
    // Same reasoning as the Sub-tasks step: a ref to a workflow this project no
    // longer has must not read as "nothing selected".
    const dangling = node.data.sub_workflow_id != null && !picked;
    const { data: repos = [] } = useProjectRepos(workflow.project_id ?? '');
    const chosen = node.data.repo_ids ?? [];
    const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? id;
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <TextField
                select
                label="Loop workflow"
                size="small"
                error={dangling}
                value={picked ? picked.id : ''}
                onChange={(e) => onNodeData({ sub_workflow_id: e.target.value || undefined })}
                helperText={
                    dangling
                        ? 'This step points at a workflow that is no longer a loop workflow in this project — pick one.'
                        : loops.length === 0
                          ? 'Create a workflow with the "Once per repo" input first'
                          : 'Runs once per repo'
                }
                fullWidth
            >
                {loops.map((w) => (
                    <MenuItem key={w.id} value={w.id}>
                        {w.name}
                    </MenuItem>
                ))}
            </TextField>
            <Link
                component={RouterLink}
                to="/workflows?new=repo"
                sx={{ fontSize: 13 }}
            >
                New loop workflow
            </Link>
            {picked && (
                <Link component={RouterLink} to={`/workflows/${picked.id}`} sx={{ fontSize: 13 }}>
                    Open {picked.name}
                </Link>
            )}
            <TextField
                select
                label="Repos"
                size="small"
                value={chosen}
                onChange={(e) => {
                    const v = e.target.value as unknown as string[];
                    onNodeData({ repo_ids: v.length > 0 ? v : undefined });
                }}
                slotProps={{
                    select: {
                        multiple: true,
                        displayEmpty: true,
                        renderValue: (v) =>
                            (v as string[]).length === 0
                                ? 'All repos'
                                : (v as string[]).map(repoName).join(', '),
                    },
                    inputLabel: { shrink: true },
                }}
                helperText="Empty loops over every repo of the project"
                fullWidth
            >
                {repos.map((r) => (
                    <MenuItem key={r.id} value={r.id}>
                        {r.name}
                    </MenuItem>
                ))}
            </TextField>
            <BoundedNumberField
                label="Max parallel"
                value={node.data.max_parallel}
                min={1}
                max={50}
                onValue={(max_parallel) => onNodeData({ max_parallel })}
                helperText="Repo runs going at once, 1-50 (default 5)"
            />
            <Explain>
                The step starts one run of the loop workflow per repo and waits for them all. Done
                (or skipped) on every repo takes the green <Box component="strong">pass</Box>{' '}
                connection; a repo run that fails takes the red{' '}
                <Box component="strong">fail</Box> connection, or comes to you with none.
            </Explain>
        </Box>
    );
}

function ConditionPanel({ node, onNodeData }: Pick<Props, 'onNodeData'> & { node: WfNode }) {
    const expression = node.data.expression ?? '';
    const parsed = expression.trim() === '' ? null : parseConditionExpression(expression);
    const error = parsed && 'error' in parsed ? parsed.error : null;
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <TextField
                size="small"
                label="Expression"
                value={expression}
                onChange={(e) => onNodeData({ expression: e.target.value })}
                error={error !== null}
                helperText={
                    error ??
                    `Write "variable operator value" or "variable exists". Operators: ${CONDITION_OPS.join(' ')}`
                }
                fullWidth
            />
            <Explain>
                A true condition takes the green <Box component="strong">true</Box> connection, a
                false one the red <Box component="strong">false</Box> connection. A variable that
                no earlier step has set parks the run for you (except with{' '}
                <Box component="code">exists</Box>, which is then false).
                <Box component="code">&gt; &lt; &gt;= &lt;=</Box> compare numbers.
            </Explain>
        </Box>
    );
}

type KvRow = [string, string];
const savedRows = (rows: KvRow[]) => rows.filter(([k]) => k.trim() !== '');
const sameRows = (a: KvRow[], b: KvRow[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * An editable key/value list stored as a record; an empty list is `undefined`.
 * A row whose key is still blank lives only here, in the field, until it has
 * one: the record saves only rows with a key.
 */
function KeyValueList({
    label,
    value,
    keyLabel,
    valueLabel,
    onChange,
}: {
    label: string;
    value: Record<string, string> | undefined;
    keyLabel: string;
    valueLabel: string;
    onChange: (next: Record<string, string> | undefined) => void;
}) {
    const stored = Object.entries(value ?? {});
    const [rows, setRows] = useState<KvRow[]>(stored);
    const [seen, setSeen] = useState(JSON.stringify(stored));
    // The saved record changed under the list (another node, an undo): show it.
    if (JSON.stringify(stored) !== seen) {
        setSeen(JSON.stringify(stored));
        if (!sameRows(savedRows(rows), stored)) setRows(stored);
    }
    const commit = (next: KvRow[]) => {
        setRows(next);
        const saved = savedRows(next);
        if (!sameRows(saved, savedRows(rows))) onChange(saved.length > 0 ? Object.fromEntries(saved) : undefined);
    };
    return (
        <Box>
            <SectionLabel>{label}</SectionLabel>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                {rows.map(([k, v], i) => (
                    <Box key={i} sx={{ display: 'flex', gap: 0.75, alignItems: 'center' }}>
                        <TextField
                            size="small"
                            label={`${keyLabel} ${i + 1}`}
                            value={k}
                            onChange={(e) =>
                                commit(rows.map((r, j) => (j === i ? [e.target.value, v] : r)))
                            }
                        />
                        <TextField
                            size="small"
                            label={`${valueLabel} ${i + 1}`}
                            value={v}
                            onChange={(e) =>
                                commit(rows.map((r, j) => (j === i ? [k, e.target.value] : r)))
                            }
                        />
                        <IconButton
                            size="small"
                            aria-label={`Remove ${keyLabel.toLowerCase()} ${i + 1}`}
                            onClick={() => commit(rows.filter((_, j) => j !== i))}
                        >
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{ fontSize: 18 }}
                            >
                                close
                            </Box>
                        </IconButton>
                    </Box>
                ))}
                <Box>
                    <Button
                        size="small"
                        variant="outlined"
                        onClick={() => commit([...rows, ['', '']])}
                    >
                        Add {keyLabel.toLowerCase()}
                    </Button>
                </Box>
            </Box>
        </Box>
    );
}

function HttpPanel({ node, onNodeData }: Pick<Props, 'onNodeData'> & { node: WfNode }) {
    const req: IWorkflowHttp = node.data.http ?? { method: 'GET', url: '' };
    const set = (patch: Partial<IWorkflowHttp>) => onNodeData({ http: { ...req, ...patch } });
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <TextField
                size="small"
                label="Name"
                value={node.data.label ?? ''}
                onChange={(e) => onNodeData({ label: e.target.value || undefined })}
                error={nameMissing(node)}
                helperText={nameMissing(node) ? NAME_ERROR : 'Prefixes the variables this step sets, e.g. name.status'}
                fullWidth
            />
            <TextField
                select
                size="small"
                label="Method"
                value={req.method}
                onChange={(e) => set({ method: e.target.value as IWorkflowHttp['method'] })}
                fullWidth
            >
                {WORKFLOW_HTTP_METHODS.map((m) => (
                    <MenuItem key={m} value={m}>
                        {m}
                    </MenuItem>
                ))}
            </TextField>
            <TextField
                size="small"
                label="URL"
                value={req.url}
                onChange={(e) => set({ url: e.target.value })}
                helperText="Use {{var}} for run variables (URL-encoded). Put {{secret:NAME}} in a header or the body, never the URL"
                fullWidth
            />
            <KeyValueList
                label="Headers"
                keyLabel="Header"
                valueLabel="Header value"
                value={req.headers}
                onChange={(headers) => set({ headers })}
            />
            <TextField
                size="small"
                label="Body"
                multiline
                minRows={2}
                maxRows={10}
                value={req.body ?? ''}
                onChange={(e) => set({ body: e.target.value || undefined })}
                fullWidth
            />
            <BoundedNumberField
                label="Timeout (seconds)"
                value={req.timeout_s}
                min={1}
                max={300}
                placeholder="30"
                onValue={(timeout_s) => set({ timeout_s })}
                helperText="1-300, default 30"
            />
            <ToggleRow
                label="Route on status"
                sub="A 2xx takes pass, anything else takes fail. Off: always pass"
                checked={req.route_on_status ?? true}
                onChange={(v) => set({ route_on_status: v ? undefined : false })}
            />
            <KeyValueList
                label="Pick from the response"
                keyLabel="Output"
                valueLabel="JSON path"
                value={req.pick}
                onChange={(pick) => set({ pick })}
            />
            <Explain>
                Runs the request itself with no AI. Picked values become run variables named{' '}
                <Box component="code">name.output</Box>.
            </Explain>
        </Box>
    );
}

function ExtractPanel({ node, onNodeData }: Pick<Props, 'onNodeData'> & { node: WfNode }) {
    const ex: IWorkflowExtract = node.data.extract ?? { file: '', mode: 'regex', pattern: '', var: '' };
    const set = (patch: Partial<IWorkflowExtract>) => onNodeData({ extract: { ...ex, ...patch } });
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            <TextField
                size="small"
                label="Name"
                value={node.data.label ?? ''}
                onChange={(e) => onNodeData({ label: e.target.value || undefined })}
                error={nameMissing(node)}
                helperText={nameMissing(node) ? NAME_ERROR : 'Prefixes the variable this step sets, e.g. name.var'}
                fullWidth
            />
            <TextField
                size="small"
                label="File"
                value={ex.file}
                onChange={(e) => set({ file: e.target.value })}
                helperText="A path or glob inside the repo"
                fullWidth
            />
            <TextField
                select
                size="small"
                label="Mode"
                value={ex.mode}
                onChange={(e) => set({ mode: e.target.value as IWorkflowExtract['mode'] })}
                fullWidth
            >
                {WORKFLOW_EXTRACT_MODES.map((m) => (
                    <MenuItem key={m} value={m}>
                        {m}
                    </MenuItem>
                ))}
            </TextField>
            <TextField
                size="small"
                label={ex.mode === 'xml' ? 'Tag name' : 'Pattern'}
                value={ex.pattern}
                onChange={(e) => set({ pattern: e.target.value })}
                fullWidth
            />
            <TextField
                size="small"
                label="Variable name"
                value={ex.var}
                onChange={(e) => set({ var: e.target.value })}
                fullWidth
            />
        </Box>
    );
}

type DeliveryMode = 'none' | 'push' | 'pr' | 'default';

const DELIVERY_MODES: Array<{ mode: DeliveryMode; title: string; sub: string }> = [
    {
        mode: 'pr',
        title: 'Push + pull request',
        sub: 'One branch and one PR per run for you to review',
    },
    { mode: 'push', title: 'Push branch', sub: 'Push the run’s branch, no PR' },
    {
        mode: 'default',
        title: 'Push to the default branch',
        sub: 'Publish straight to the default branch, no review',
    },
    { mode: 'none', title: 'Keep local', sub: 'Leave the work in the worktree' },
];

function deliveryMode(w: IWorkflow): DeliveryMode {
    if (!w.push_code) return 'none';
    if (w.push_to_default) return 'default';
    return w.raises_pr ? 'pr' : 'push';
}

const DELIVERY_PATCH: Record<
    DeliveryMode,
    Pick<IWorkflow, 'push_code' | 'raises_pr' | 'push_to_default'>
> = {
    none: { push_code: false, raises_pr: false, push_to_default: false },
    push: { push_code: true, raises_pr: false, push_to_default: false },
    pr: { push_code: true, raises_pr: true, push_to_default: false },
    default: { push_code: true, raises_pr: false, push_to_default: true },
};

function EndPanel({
    workflow,
    node,
    onChange,
    onNodeData,
}: Pick<Props, 'workflow' | 'onChange' | 'onNodeData'> & { node: WfNode | null }) {
    // Only a loop workflow's runs can be skipped: a For-each step counts them
    // apart from the completed ones.
    const skipBox =
        workflow.input_kind === 'repo' && node ? (
            <FormControlLabel
                label="Counts as skipped"
                control={
                    <Checkbox
                        checked={node.data.result === 'skipped'}
                        onChange={(_, v) => onNodeData({ result: v ? 'skipped' : undefined })}
                    />
                }
            />
        ) : null;
    if (workflow.input_kind === 'sub_task') {
        return (
            <Explain>
                The sub-task is done: its work stays on the Task&apos;s branch and it goes to
                review. The Task workflow pushes and opens the pull request once every sub-task is
                done.
            </Explain>
        );
    }
    const mode = deliveryMode(workflow);
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            {skipBox}
            <ToggleRow
                label="Use a worktree"
                sub="All steps share one checkout and branch"
                checked={workflow.use_worktree}
                onChange={(v) => onChange({ use_worktree: v })}
            />
            <Box>
                <SectionLabel>Delivery</SectionLabel>
                <Box sx={{ display: 'grid', gap: 0.75 }}>
                    {DELIVERY_MODES.map((d) => (
                        <SelectableCard
                            key={d.mode}
                            title={d.title}
                            sub={d.sub}
                            selected={mode === d.mode}
                            onClick={() => onChange(DELIVERY_PATCH[d.mode])}
                        />
                    ))}
                </Box>
            </Box>
        </Box>
    );
}

export function WorkflowInspector(props: Props) {
    const type = props.node?.type ?? 'start';
    return (
        <Box
            component="aside"
            aria-label="Inspector"
            sx={{
                p: 2,
                borderRadius: '12px',
                border: `1px solid ${COLOR.border.base}`,
                background: COLOR.bg.elevated,
                overflowY: 'auto',
                minWidth: 0,
                minHeight: 0,
                flex: 1,
            }}
        >
            <Typography
                variant='subtitle2'
                sx={{ fontSize: 14, fontWeight: 600, color: COLOR.text.primary, mb: 1.5 }}
                component='h4'>
                {TITLES[type]}
            </Typography>
            {type === 'start' && (
                <StartInspector
                    workflow={props.workflow}
                    projects={props.projects}
                    onChange={props.onChange}
                />
            )}
            {type === 'agent' && props.node && (
                <AgentPanel node={props.node} agents={props.agents} onNodeData={props.onNodeData} />
            )}
            {type === 'owner' && (
                <Explain>
                    Optional — add this only when you want to approve before the workflow continues.
                    When a step connects here, the run pauses and the item comes back to you as
                    Waiting for info. Reply on the item and the run continues along this node&apos;s
                    pass connection.
                </Explain>
            )}
            {/* Each step panel is keyed by its node: field text not yet saved (a bad number, a header row with no key) belongs to the step it was typed in. */}
            {type === 'subtasks' && props.node && (
                <SubtasksPanel
                    key={props.node.id}
                    workflow={props.workflow}
                    workflows={props.workflows}
                    node={props.node}
                    onNodeData={props.onNodeData}
                />
            )}
            {type === 'script' && props.node && (
                <ScriptPanel key={props.node.id} node={props.node} onNodeData={props.onNodeData} />
            )}
            {type === 'foreach' && props.node && (
                <ForeachPanel
                    key={props.node.id}
                    workflow={props.workflow}
                    workflows={props.workflows}
                    node={props.node}
                    onNodeData={props.onNodeData}
                />
            )}
            {type === 'condition' && props.node && (
                <ConditionPanel key={props.node.id} node={props.node} onNodeData={props.onNodeData} />
            )}
            {type === 'http' && props.node && (
                <HttpPanel key={props.node.id} node={props.node} onNodeData={props.onNodeData} />
            )}
            {type === 'extract' && props.node && (
                <ExtractPanel key={props.node.id} node={props.node} onNodeData={props.onNodeData} />
            )}
            {type === 'end' && (
                <EndPanel
                    workflow={props.workflow}
                    node={props.node}
                    onChange={props.onChange}
                    onNodeData={props.onNodeData}
                />
            )}
        </Box>
    );
}
