import {
    lazy,
    Suspense,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type DragEvent,
} from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
    Panel,
    ReactFlowProvider,
    useReactFlow,
    type Connection,
    type OnEdgesChange,
    type OnNodesChange,
    type OnSelectionChangeFunc,
} from '@xyflow/react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tabs from '@mui/material/Tabs';
import Tab from '@mui/material/Tab';
import Alert from '@mui/material/Alert';
import Typography from '@mui/material/Typography';
import CircularProgress from '@mui/material/CircularProgress';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import {
    validateWorkflowGraph,
    type IWorkflow,
    type IWorkflowGraphError,
    type UpdateWorkflowInput,
} from '@atlas/shared';
import { api, AtlasApiError } from '../../api/api.js';
import {
    useWorkflow,
    useWorkflows,
    useStartWorkflowRun,
    useUpdateWorkflow,
    useDeleteWorkflow,
} from '../../hooks/useWorkflows.js';
import { useAgents } from '../../hooks/useAgents.js';
import { useProjects } from '../../hooks/useProjects.js';
import { useTabParam } from '../../hooks/useTabParam.js';
import { useDraftGuard } from '../../hooks/useDraftGuard.js';
import { useToast } from '../../hooks/useToast.js';
import { toastFromError } from '../../utils/apiErrorToast.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useProjectRole } from '../../hooks/useTeam.js';
import { useSetPageTitle } from '../../components/shell/index.js';
import { ConfirmActionModal } from '../../components/ConfirmActionModal.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { WorkflowCanvas } from './WorkflowCanvas.js';
import { WorkflowHeader } from './WorkflowHeader.js';
import { WorkflowInspector } from './WorkflowInspector.js';
import { NodePalette, PALETTE_MIME, type IPaletteItem } from './NodePalette.js';
import {
    connectEdges,
    newNodeId,
    normalizeGraph,
    toFlow,
    toGraph,
    type IWfNodeData,
    type WfEdge,
    type WfNode,
} from './graph.js';
import { tidyGraph } from './layout.js';

// Org admins only, behind a tab: keeps its code out of the builder's first load.
const WorkflowRunsTab = lazy(() =>
    import('./WorkflowRunsTab.js').then((m) => ({ default: m.WorkflowRunsTab }))
);
const RunWorkflowDialog = lazy(() =>
    import('./RunWorkflowDialog.js').then((m) => ({ default: m.RunWorkflowDialog }))
);
const WorkflowEvalsTab = lazy(() =>
    import('./WorkflowEvalsTab.js').then((m) => ({ default: m.WorkflowEvalsTab }))
);

/** While a lazy tab loads: centered, holding the tab's height so the page does not jump when it lands. */
const TAB_LOADING = (
    <Box
        data-testid="wf-tab-loading"
        sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 320 }}
    >
        <CircularProgress size={24} aria-label="Loading" />
    </Box>
);

const TAB_KEYS = ['builder', 'runs', 'evals'] as const;
type TabKey = (typeof TAB_KEYS)[number];

function toUpdate(w: IWorkflow): UpdateWorkflowInput {
    // Schedule fields mean nothing off a schedule trigger. Picking Schedule fills in a default
    // (daily 09:00); without this, switching back left them behind, so the draft read as
    // changed and Run now said "Save your changes".
    const scheduled = w.trigger === 'schedule';
    return {
        name: w.name.trim(),
        description: w.description,
        project_id: w.project_id,
        status: w.status,
        graph: normalizeGraph(w.graph),
        input_kind: w.input_kind,
        trigger: w.trigger,
        use_worktree: w.use_worktree,
        push_code: w.push_code,
        raises_pr: w.raises_pr,
        push_to_default: w.push_to_default,
        max_loops: w.max_loops,
        max_parallel_runs: w.max_parallel_runs,
        schedule_preset: scheduled ? w.schedule_preset : null,
        schedule_time_of_day: scheduled ? w.schedule_time_of_day : null,
        schedule_weekday: scheduled ? w.schedule_weekday : null,
        cron_expr: scheduled ? w.cron_expr : null,
        runner_labels: w.runner_labels,
    };
}

/** What a fresh node starts with: the validator wants a name and a request or extract on HTTP and Extract steps. */
function newNodeData(item: IPaletteItem): IWfNodeData {
    switch (item.type) {
        case 'agent':
            return item.agent_id ? { agent_id: item.agent_id } : {};
        case 'condition':
            return { expression: '' };
        case 'http':
            return { label: 'http', http: { method: 'GET', url: '' } };
        case 'extract':
            return { label: 'extract', extract: { file: '', mode: 'regex', pattern: '', var: '' } };
        default:
            return {};
    }
}

function graphErrorsOf(err: unknown): IWorkflowGraphError[] {
    if (!(err instanceof AtlasApiError)) return [];
    const details = err.details as { graph_errors?: IWorkflowGraphError[] } | undefined;
    return details?.graph_errors ?? [];
}

function GraphErrors({ errors }: { errors: IWorkflowGraphError[] }) {
    if (errors.length === 0) return null;
    return (
        <Alert severity="error" sx={{ mb: 3 }} data-testid="graph-errors">
            <Typography sx={{ fontSize: 13, fontWeight: 600, mb: 1 }}>Fix before saving</Typography>
            <Box component="ul" sx={{ m: 0, pl: 4 }}>
                {errors.map((e, i) => (
                    <Box component="li" key={`${e.node_id ?? 'graph'}-${i}`} sx={{ fontSize: 13 }}>
                        {e.message}
                    </Box>
                ))}
            </Box>
        </Alert>
    );
}

function WorkflowEditor({ initial }: { initial: IWorkflow }) {
    const navigate = useNavigate();
    const toast = useToast();
    const theme = useTheme();
    const phone = useMediaQuery(theme.breakpoints.down('sm'));
    const me = useCurrentUser();
    // The workflow's project admins edit it (org admins: every one,
    // and the only editors of an org workflow); members run it; viewers read.
    const { canWrite, canAdmin } = useProjectRole(initial.project_id ?? undefined);
    const readOnly = phone || !canAdmin;
    const { screenToFlowPosition, fitView } = useReactFlow<WfNode, WfEdge>();
    const canvasRef = useRef<HTMLDivElement>(null);
    // Eval fixtures and their parked runs are org-admin data (authz-routes).
    const canEvals = !me || me.org_role === 'admin';
    const [tab, setTab] = useTabParam<TabKey>(canEvals ? TAB_KEYS : ['builder', 'runs'], 'builder');

    const { data: agents = [] } = useAgents();
    const { data: projects = [] } = useProjects();
    const { data: workflows = [] } = useWorkflows();
    const qc = useQueryClient();
    const update = useUpdateWorkflow();
    const remove = useDeleteWorkflow();
    const start = useStartWorkflowRun();

    const [baseline, setBaseline] = useState(initial);
    const [settings, setSettings] = useState(initial);
    const [nodes, setNodes] = useState<WfNode[]>(() => toFlow(initial.graph).nodes);
    const [edges, setEdges] = useState<WfEdge[]>(() => toFlow(initial.graph).edges);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [serverErrors, setServerErrors] = useState<IWorkflowGraphError[]>([]);
    const [runOpen, setRunOpen] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    /** Positions from before the last Tidy up, so one press puts them back. */
    const [preTidy, setPreTidy] = useState<WfNode[] | null>(null);

    const graph = useMemo(() => toGraph(nodes, edges), [nodes, edges]);
    const draft = useMemo(() => ({ ...settings, graph }), [settings, graph]);
    const dirty = useMemo(
        () => JSON.stringify(toUpdate(draft)) !== JSON.stringify(toUpdate(baseline)),
        [draft, baseline]
    );
    useDraftGuard(dirty);

    // Another tab (or an SSE-driven refetch) saved this workflow: adopt it
    // unless the Owner has edits in flight. Keyed on updated_at only — the
    // draft must not reset on every render.
    const adopt = useCallback((w: IWorkflow) => {
        setBaseline(w);
        setSettings(w);
        const flow = toFlow(w.graph);
        setNodes(flow.nodes);
        setEdges(flow.edges);
    }, []);
    useEffect(() => {
        if (dirty || initial.updated_at === baseline.updated_at) return;
        adopt(initial);
    }, [initial.updated_at]);

    useEffect(() => setServerErrors((prev) => (prev.length ? [] : prev)), [graph]);

    const clientErrors = useMemo(
        () => validateWorkflowGraph(graph, settings.input_kind),
        [graph, settings.input_kind]
    );
    const errors = clientErrors.length ? clientErrors : serverErrors;
    const errorNodeIds = useMemo(
        () => new Set(errors.flatMap((e) => (e.node_id ? [e.node_id] : []))),
        [errors]
    );

    const context = useMemo(
        () => ({
            agentsById: new Map(agents.map((a) => [a.id, a])),
            workflowsById: new Map(workflows.map((w) => [w.id, w])),
            errorNodeIds,
            runStates: null,
            delivery: settings,
        }),
        [agents, workflows, errorNodeIds, settings]
    );

    const onNodesChange = useCallback(
        (c: Parameters<OnNodesChange<WfNode>>[0]) => setNodes((ns) => c.applyTo(ns)),
        []
    );
    const onEdgesChange = useCallback(
        (c: Parameters<OnEdgesChange<WfEdge>>[0]) => setEdges((es) => c.applyTo(es)),
        []
    );
    const onConnect = useCallback((c: Connection) => setEdges((es) => connectEdges(es, c)), []);
    const onSelectionChange = useCallback<OnSelectionChangeFunc<WfNode, WfEdge>>(
        ({ nodes: sel }) => setSelectedId(sel[0]?.id ?? null),
        []
    );

    const addNode = useCallback(
        (item: IPaletteItem, screen?: { x: number; y: number }) => {
            const rect = canvasRef.current?.getBoundingClientRect();
            const at = screen ?? {
                x: (rect?.left ?? 0) + (rect?.width ?? 0) / 2,
                y: (rect?.top ?? 0) + (rect?.height ?? 0) / 2,
            };
            const p = screenToFlowPosition(at);
            const id = newNodeId(item.type);
            setNodes((ns) => {
                // Palette clicks all target the canvas centre; step each new
                // node down past any node already sitting there so they
                // never stack invisibly on top of each other.
                const position = { x: p.x, y: p.y - 32 };
                while (
                    ns.some(
                        (n) =>
                            Math.abs(n.position.x - position.x) < 40 &&
                            Math.abs(n.position.y - position.y) < 40
                    )
                ) {
                    position.y += 80;
                }
                const node: WfNode = {
                    id,
                    type: item.type,
                    position,
                    data: newNodeData(item),
                    selected: true,
                };
                return [...ns.map((n) => ({ ...n, selected: false })), node];
            });
            setSelectedId(id);
        },
        [screenToFlowPosition]
    );

    // Tidy up is a button and only a button: never on load, never on save.
    // Rearranging an Owner's own layout behind their back would be worse than
    // the mess it fixes, so it is one deliberate press with one undo.
    const tidy = useCallback(() => {
        const at = new Map(tidyGraph(toGraph(nodes, edges)).nodes.map((n) => [n.id, n.position]));
        setPreTidy(nodes);
        setNodes((ns) => ns.map((n) => ({ ...n, position: at.get(n.id) ?? n.position })));
        // After the positions land, so the viewport frames the new layout.
        requestAnimationFrame(() => void fitView({ padding: 0.2, maxZoom: 1.1 }));
    }, [nodes, edges, fitView]);

    const undoTidy = useCallback(() => {
        if (!preTidy) return;
        setNodes(preTidy);
        setPreTidy(null);
        requestAnimationFrame(() => void fitView({ padding: 0.2, maxZoom: 1.1 }));
    }, [preTidy, fitView]);

    const onDrop = useCallback(
        (e: DragEvent<HTMLDivElement>) => {
            const raw = e.dataTransfer.getData(PALETTE_MIME);
            if (!raw) return;
            e.preventDefault();
            addNode(JSON.parse(raw) as IPaletteItem, { x: e.clientX, y: e.clientY });
        },
        [addNode]
    );

    const selectedNode = nodes.find((n) => n.id === selectedId) ?? null;
    const onNodeData = useCallback(
        (patch: IWfNodeData) =>
            setNodes((ns) =>
                ns.map((n) => (n.id === selectedId ? { ...n, data: { ...n.data, ...patch } } : n))
            ),
        [selectedId]
    );
    const onSettings = useCallback(
        (patch: Partial<IWorkflow>) => setSettings((s) => ({ ...s, ...patch })),
        []
    );

    async function save() {
        try {
            const saved = await update.mutateAsync({
                id: baseline.id,
                input: { ...toUpdate(draft), base_updated_at: baseline.updated_at },
            });
            setBaseline(saved);
            setSettings(saved);
            toast.show({ message: 'Workflow saved' });
        } catch (err) {
            // Someone saved since this tab loaded; overwriting would undo their changes.
            if (err instanceof AtlasApiError && err.status === 409) {
                const id = baseline.id;
                toast.show({
                    message: 'Someone else saved this workflow',
                    detail: err.message,
                    action: {
                        label: 'Load their version',
                        onClick: () =>
                            void qc
                                .fetchQuery({
                                    queryKey: ['workflows', 'detail', id],
                                    queryFn: () => api.workflows.get(id),
                                })
                                .then(adopt),
                    },
                });
                return;
            }
            setServerErrors(graphErrorsOf(err));
            toast.show({
                message: 'Could not save workflow',
                detail: err instanceof Error ? err.message : String(err),
            });
        }
    }

    async function runNow() {
        if (baseline.input_kind === 'item') {
            setRunOpen(true);
            return;
        }
        try {
            const { run_id } = await start.mutateAsync({ workflowId: baseline.id });
            navigate(`/workflows/${baseline.id}/runs/${run_id}`);
        } catch (err) {
            toast.show(toastFromError(err, navigate, 'Could not start run'));
        }
    }

    async function confirmDelete() {
        try {
            await remove.mutateAsync(baseline.id);
            toast.show({ message: `${baseline.name} deleted` });
            navigate('/workflows');
        } catch (err) {
            setDeleteOpen(false);
            toast.show({
                message: 'Could not delete workflow',
                detail: err instanceof Error ? err.message : String(err),
            });
        }
    }

    const projectName = projects.find((p) => p.id === settings.project_id)?.name ?? 'No project';
    const runDisabledReason =
        settings.input_kind === 'sub_task'
            ? 'Runs from a Task workflow’s Sub-tasks step'
            : settings.input_kind === 'repo'
              ? 'Runs from a For-each step'
              : dirty
                ? 'Save your changes before running'
                : start.isPending
                  ? 'Starting…'
                  : null;

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <WorkflowHeader
                workflow={draft}
                projectName={projectName}
                dirty={dirty}
                saveDisabled={!dirty || clientErrors.length > 0 || !settings.name.trim()}
                saving={update.isPending}
                runDisabledReason={runDisabledReason}
                onScheduleChange={canAdmin ? onSettings : undefined}
                canEdit={canAdmin}
                canPublish={!me || me.org_role === 'admin'}
                canRun={canWrite}
                onSave={() => void save()}
                onRun={() => void runNow()}
                onDelete={() => setDeleteOpen(true)}
            />

            <Box sx={{ borderBottom: `1px solid ${ATLAS_PALETTE.slate10}`, mb: 3 }}>
                <Tabs
                    value={tab}
                    onChange={(_, v: TabKey) => setTab(v)}
                    sx={{
                        minHeight: 42,
                        '& .MuiTabs-indicator': {
                            backgroundColor: ATLAS_PALETTE.brandBlue,
                            height: 2,
                        },
                        '& .MuiTab-root': {
                            minHeight: 42,
                            textTransform: 'none',
                            fontWeight: 500,
                            fontSize: 13.5,
                            color: ATLAS_PALETTE.slate60,
                            '&.Mui-selected': { color: ATLAS_PALETTE.brandBlue, fontWeight: 600 },
                        },
                    }}
                >
                    <Tab value="builder" label="Builder" />
                    <Tab value="runs" label="Runs" />
                    {canEvals && <Tab value="evals" label="Evals" />}
                </Tabs>
            </Box>

            {tab === 'runs' ? (
                <Suspense fallback={TAB_LOADING}>
                    <WorkflowRunsTab
                        workflowId={baseline.id}
                        inputKind={baseline.input_kind}
                        canRun={canWrite}
                    />
                </Suspense>
            ) : tab === 'evals' ? (
                <Suspense fallback={TAB_LOADING}>
                    <WorkflowEvalsTab workflowId={baseline.id} />
                </Suspense>
            ) : (
                <>
                    <GraphErrors errors={errors} />
                    {phone && (
                        <Alert severity="info" sx={{ mb: 3 }}>
                            The canvas is read-only on a phone. Open this workflow on a tablet or
                            desktop to edit it.
                        </Alert>
                    )}
                    <Box
                        sx={{
                            display: 'grid',
                            gap: 3,
                            // Read-only: no palette or inspector, the canvas takes the row.
                            gridTemplateColumns: readOnly
                                ? 'minmax(0, 1fr)'
                                : {
                                      xs: 'minmax(0, 1fr)',
                                      md: '200px minmax(0, 1fr)',
                                      lg: '220px minmax(0, 1fr) 320px',
                                  },
                            gridTemplateRows: { lg: 'minmax(520px, calc(100vh - 300px))' },
                        }}
                    >
                        {!readOnly && (
                            <Box
                                sx={{
                                    display: 'flex',
                                    minHeight: 0,
                                    maxHeight: { xs: 280, md: 'calc(100vh - 300px)' },
                                }}
                            >
                                <NodePalette
                                    agents={agents}
                                    showSubtasks={settings.input_kind === 'item'}
                                    showForeach={settings.input_kind === 'none'}
                                    onAdd={(item) => addNode(item)}
                                />
                            </Box>
                        )}
                        <Box
                            ref={canvasRef}
                            sx={{ height: { xs: 420, md: 'calc(100vh - 300px)' }, minHeight: 420 }}
                        >
                            <WorkflowCanvas
                                nodes={nodes}
                                edges={edges}
                                context={context}
                                readOnly={readOnly}
                                onNodesChange={onNodesChange}
                                onEdgesChange={onEdgesChange}
                                onConnect={onConnect}
                                onSelectionChange={onSelectionChange}
                                onDrop={onDrop}
                            >
                                {!readOnly && (
                                    <Panel position="top-right">
                                        <Button
                                            size="small"
                                            variant="outlined"
                                            onClick={preTidy ? undoTidy : tidy}
                                            sx={{
                                                background: ATLAS_PALETTE.white,
                                                textTransform: 'none',
                                            }}
                                        >
                                            {preTidy ? 'Undo tidy' : 'Tidy up'}
                                        </Button>
                                    </Panel>
                                )}
                            </WorkflowCanvas>
                        </Box>
                        {!readOnly && (
                            <Box
                                sx={{
                                    gridColumn: { md: '1 / -1', lg: 'auto' },
                                    minHeight: 0,
                                    display: 'flex',
                                    flexDirection: 'column',
                                }}
                            >
                                <WorkflowInspector
                                    workflow={settings}
                                    node={selectedNode}
                                    agents={agents}
                                    projects={projects}
                                    workflows={workflows}
                                    onChange={onSettings}
                                    onNodeData={onNodeData}
                                />
                            </Box>
                        )}
                    </Box>
                </>
            )}

            {runOpen && (
                <Suspense fallback={null}>
                    <RunWorkflowDialog workflow={baseline} onClose={() => setRunOpen(false)} />
                </Suspense>
            )}
            <ConfirmActionModal
                open={deleteOpen}
                title="Delete workflow?"
                body={`${baseline.name} and its run history will be removed. Items queued for it go back to unassigned.`}
                confirmLabel="Delete"
                tone="destructive"
                busy={remove.isPending}
                onCancel={() => setDeleteOpen(false)}
                onConfirm={() => void confirmDelete()}
            />
        </Box>
    );
}

export function WorkflowBuilder() {
    const { id = '' } = useParams<{ id: string }>();
    const { data: workflow, isLoading, error } = useWorkflow(id);
    useSetPageTitle(workflow?.name ?? 'Workflow', 'Workflow');

    if (isLoading) {
        return (
            <Box sx={{ p: 8, display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={32} sx={{ color: ATLAS_PALETTE.brandBlue }} />
            </Box>
        );
    }
    if (!workflow) {
        return (
            <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
                <Typography sx={{ fontSize: 16, color: ATLAS_PALETTE.slate60 }}>
                    {error instanceof AtlasApiError && error.status !== 404
                        ? error.message
                        : 'Workflow not found.'}
                </Typography>
            </Box>
        );
    }
    return (
        <ReactFlowProvider>
            <WorkflowEditor key={workflow.id} initial={workflow} />
        </ReactFlowProvider>
    );
}
