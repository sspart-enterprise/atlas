import { Suspense, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Alert from '@mui/material/Alert';
import type { IWorkflow } from '@atlas/shared';
import { useWorkflows } from '../hooks/useWorkflows.js';
import { useProjects } from '../hooks/useProjects.js';
import { useProjectRoles } from '../hooks/useTeam.js';
import { EmptyState } from '../components/EmptyState.js';
import { PageFab, useSetPageTitle } from '../components/shell/index.js';
import { COLOR } from '../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { relativeTime } from '../utils/time.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { ImportWorkflowDialog } from './workflows/ImportWorkflowDialog.js';
import { INPUT_KIND_LABEL, graphAgentIds, triggerLabel } from './workflows/labels.js';
import { PageHeader } from '../components/PageHeader.js';

// It pulls the shared workflow schemas (zod): kept out of the list's first-visit bundle.
const NewWorkflowDialog = lazyNamed(() => import('./workflows/NewWorkflowDialog.js'), 'NewWorkflowDialog');

const GRID_SX = {
    display: 'grid',
    gridTemplateColumns: {
        xs: '1fr',
        sm: 'repeat(2, minmax(0, 1fr))',
        lg: 'repeat(3, minmax(0, 1fr))',
    },
    gap: 1.5,
} as const;

function StatusPill({ active }: { active: boolean }) {
    return (
        <Box
            component="span"
            sx={{
                px: 1,
                height: 20,
                display: 'inline-flex',
                alignItems: 'center',
                borderRadius: '9999px',
                fontSize: 10.5,
                fontWeight: 600,
                letterSpacing: '0.02em',
                background: active ? COLOR.success.bg : COLOR.neutral.bg,
                color: active ? COLOR.success.text : COLOR.text.secondary,
                flexShrink: 0,
            }}
        >
            {active ? 'Active' : 'Inactive'}
        </Box>
    );
}

function Meta({ label, value }: { label: string; value: string }) {
    return (
        <Box sx={{ minWidth: 0 }}>
            <Typography variant='caption' sx={{ color: COLOR.text.secondary, lineHeight: 1.6 }}>
                {label}
            </Typography>
            <Typography
                sx={{
                    fontSize: 12.5,
                    color: COLOR.text.primary,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                }}
            >
                {value}
            </Typography>
        </Box>
    );
}

function WorkflowCard({
    wf,
    projectName,
    onOpen,
}: {
    wf: IWorkflow;
    projectName: string;
    onOpen: () => void;
}) {
    const steps = graphAgentIds(wf.graph).length;
    const trigger = triggerLabel(wf);
    return (
        <Box
            role="button"
            tabIndex={0}
            onClick={onOpen}
            onKeyDown={(e) => {
                if (e.key === 'Enter') onOpen();
            }}
            sx={{
                p: 2,
                borderRadius: '12px',
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: 1.5,
                minWidth: 0,
                transition: 'box-shadow 150ms ease, transform 150ms ease',
                '&:hover': { boxShadow: COLOR.shadow.md, transform: 'translateY(-1px)' },
                '&:focus-visible': {
                    outline: `2px solid ${COLOR.brand.mark}`,
                    outlineOffset: '-2px',
                },
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.25 }}>
                <Box
                    component="span"
                    className="material-symbols-rounded"
                    aria-hidden="true"
                    sx={{
                        fontSize: 20,
                        p: 0.75,
                        borderRadius: '8px',
                        color: COLOR.brand.text,
                        background: COLOR.brand.bg,
                    }}
                >
                    account_tree
                </Box>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography
                        sx={{
                            fontSize: 15,
                            fontWeight: 600,
                            color: COLOR.text.primary,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                        }}
                    >
                        {wf.name}
                    </Typography>
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        {projectName} ·{' '}
                        <Box component="span" sx={{ fontFamily: font.mono }}>
                            {steps}
                        </Box>{' '}
                        {steps === 1 ? 'agent' : 'agents'}
                    </Typography>
                </Box>
                <StatusPill active={wf.status === 'active'} />
            </Box>
            {wf.description && (
                <Typography
                    sx={{
                        fontSize: 12.5,
                        color: COLOR.text.secondary,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                    }}
                >
                    {wf.description}
                </Typography>
            )}
            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 1,
                    pt: 1.5,
                    mt: 'auto',
                    borderTop: `1px solid ${COLOR.border.base}`,
                }}
            >
                <Meta label="Trigger" value={trigger} />
                <Meta label="Input" value={INPUT_KIND_LABEL[wf.input_kind]} />
                <Meta label="Last run" value={relativeTime(wf.last_run_at)} />
            </Box>
        </Box>
    );
}

export function Workflows() {
    useSetPageTitle('Workflows');
    const navigate = useNavigate();
    const { data: workflows, isLoading, error } = useWorkflows();
    const { data: projects = [] } = useProjects();
    // `/workflows?new=repo` (the For-each inspector's "New loop workflow") opens the create flow
    // with the repo input kind preset.
    const [params] = useSearchParams();
    const presetKind = params.get('new') === 'repo' ? ('repo' as const) : undefined;
    const [newOpen, setNewOpen] = useState(presetKind !== undefined);
    const [importOpen, setImportOpen] = useState(false);
    // Creating or importing a workflow needs admin on some project.
    const roleOf = useProjectRoles(projects.map((p) => p.id));
    const canCreate = projects.some((p) => roleOf(p.id).canAdmin);

    const projectName = useMemo(() => {
        const byId = new Map(projects.map((p) => [p.id, p.name]));
        return (id: string | null) => (id ? (byId.get(id) ?? 'Unknown project') : 'No project');
    }, [projects]);
    const activeCount = workflows?.filter((w) => w.status === 'active').length ?? 0;

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="account_tree"
                title="Workflows"
                subtitle={
                    <>
                        <Box component="span" sx={{ fontFamily: font.mono }}>
                            {workflows?.length ?? 0}
                        </Box>{' '}
                        {workflows?.length === 1 ? 'workflow' : 'workflows'} ·{' '}
                        <Box component="span" sx={{ fontFamily: font.mono }}>
                            {activeCount}
                        </Box>{' '}
                        active
                    </>
                }
                actions={
                    canCreate && (
                        <>
                            <Button
                                variant="outlined"
                                onClick={() => setImportOpen(true)}
                                startIcon={
                                    <Box
                                        component="span"
                                        className="material-symbols-rounded"
                                        aria-hidden="true"
                                        sx={{ fontSize: 18 }}
                                    >
                                        upload
                                    </Box>
                                }
                                sx={{
                                    textTransform: 'none',
                                    fontWeight: 600,
                                    fontSize: 13.5,
                                    px: 1.5,
                                    py: 0.625,
                                }}
                            >
                                Import
                            </Button>
                            <Button
                                variant="contained"
                                onClick={() => setNewOpen(true)}
                                startIcon={
                                    <Box
                                        component="span"
                                        className="material-symbols-rounded"
                                        aria-hidden="true"
                                        sx={{ fontSize: 18 }}
                                    >
                                        add
                                    </Box>
                                }
                                sx={{
                                    textTransform: 'none',
                                    fontWeight: 600,
                                    fontSize: 13.5,
                                    px: 1.5,
                                    py: 0.625,
                                    bgcolor: COLOR.brand.fill,
                                    boxShadow: 'none',
                                    display: { xs: 'none', md: 'inline-flex' },
                                    '&:hover': {
                                        bgcolor: COLOR.brand.fillHover,
                                        boxShadow: 'none',
                                    },
                                }}
                            >
                                New workflow
                            </Button>
                        </>
                    )
                }
            />

            {error ? (
                <Alert severity="error">Couldn&apos;t load workflows: {error.message}</Alert>
            ) : isLoading ? (
                <Box sx={GRID_SX}>
                    {Array.from({ length: 3 }).map((_, i) => (
                        <Skeleton
                            key={i}
                            variant="rounded"
                            height={168}
                            sx={{ borderRadius: '12px' }}
                        />
                    ))}
                </Box>
            ) : !workflows || workflows.length === 0 ? (
                <EmptyState
                    variant="dashed"
                    icon={
                        <Box
                            component="span"
                            className="material-symbols-rounded"
                            aria-hidden="true"
                            sx={{ fontSize: 32 }}
                        >
                            account_tree
                        </Box>
                    }
                    title="No workflows yet"
                    description="A workflow decides which agents run on your items, in what order, and what happens when a step passes, fails or needs you. Start blank or from a template."
                    // Mirrors the Agents empty state: authoring your own and
                    // taking one from the catalog are both first-class here.
                    // Labelled "Create new" rather than "New workflow" on
                    // purpose — the page header and the FAB already expose that
                    // exact accessible name, and a third would make
                    // `getByRole('button', { name: 'New workflow' })` ambiguous.
                    actions={
                        <>
                            {canCreate && (
                                <Button variant="outlined" onClick={() => setNewOpen(true)}>
                                    Create new
                                </Button>
                            )}
                            <Button
                                variant="contained"
                                onClick={() => navigate('/agents/marketplace?tab=workflows')}
                            >
                                Browse marketplace
                            </Button>
                        </>
                    }
                />
            ) : (
                <Box sx={GRID_SX}>
                    {workflows.map((wf) => (
                        <WorkflowCard
                            key={wf.id}
                            wf={wf}
                            projectName={projectName(wf.project_id)}
                            onOpen={() => navigate(`/workflows/${wf.id}`)}
                        />
                    ))}
                </Box>
            )}

            {newOpen && (
                <Suspense fallback={null}>
                    <NewWorkflowDialog
                        open
                        onClose={() => setNewOpen(false)}
                        {...(presetKind ? { inputKind: presetKind } : {})}
                    />
                </Suspense>
            )}
            {importOpen && <ImportWorkflowDialog open onClose={() => setImportOpen(false)} />}
            {canCreate && <PageFab onClick={() => setNewOpen(true)} label="New workflow" />}
        </Box>
    );
}
