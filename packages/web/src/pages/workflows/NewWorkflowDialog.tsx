import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import TextField from '@mui/material/TextField';
import MenuItem from '@mui/material/MenuItem';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Alert from '@mui/material/Alert';
import { WORKFLOW_TRIGGERS, type WorkflowInputKind, type WorkflowTrigger } from '@atlas/shared';
import { useProjects } from '../../hooks/useProjects.js';
import { useProjectRoles } from '../../hooks/useTeam.js';
import { useAgents } from '../../hooks/useAgents.js';
import {
    useCreateWorkflow,
    useCreateWorkflowFromTemplate,
    useWorkflowTemplates,
} from '../../hooks/useWorkflows.js';
import { COLOR } from '../../theme/colors.js';
import { AgentChips } from './AgentChips.js';
import {
    INPUT_KIND_LABEL,
    TRIGGER_LABEL,
    agentLabel,
    deliveryLabel,
    templateAgentIds,
} from './labels.js';

const BLANK = 'blank';

interface OptionCardProps {
    title: string;
    description: string;
    meta: string;
    selected: boolean;
    onClick: () => void;
    children?: React.ReactNode;
}

function OptionCard({ title, description, meta, selected, onClick, children }: OptionCardProps) {
    return (
        <Box
            role="radio"
            aria-checked={selected}
            aria-label={title}
            tabIndex={0}
            onClick={onClick}
            onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onClick();
            }}
            sx={{
                p: 1.5,
                borderRadius: '12px',
                cursor: 'pointer',
                border: `1.5px solid ${selected ? COLOR.brand.mark : COLOR.border.base}`,
                background: selected ? COLOR.brand.bg : COLOR.bg.elevated,
                transition: 'border-color 120ms ease, background 120ms ease',
                '&:hover': {
                    borderColor: selected ? COLOR.brand.mark : COLOR.border.control,
                },
            }}
        >
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 1,
                }}
            >
                <Typography sx={{ fontSize: 14, fontWeight: 600, color: COLOR.text.primary }}>
                    {title}
                </Typography>
                <Typography
                    sx={{ fontSize: 11, color: COLOR.text.secondary, whiteSpace: 'nowrap' }}
                >
                    {meta}
                </Typography>
            </Box>
            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mt: 0.5 }}>
                {description}
            </Typography>
            {children}
        </Box>
    );
}

export function NewWorkflowDialog({
    open,
    onClose,
    templateId = BLANK,
    inputKind,
}: {
    open: boolean;
    onClose: () => void;
    /** Pre-selects a template (the marketplace's "Use in a project"). */
    templateId?: string;
    /** Blank workflows are born with this input kind (the For-each inspector's "New loop workflow"). */
    inputKind?: WorkflowInputKind;
}) {
    const navigate = useNavigate();
    const { data: allProjects = [] } = useProjects();
    // A project's workflows are its admins' to create.
    const roleOf = useProjectRoles(allProjects.map((p) => p.id));
    const projects = allProjects.filter((p) => roleOf(p.id).canAdmin);
    const { data: agents = [] } = useAgents();
    const { data: templates = [] } = useWorkflowTemplates({ enabled: open && inputKind !== 'repo' });
    const createBlank = useCreateWorkflow();
    const createFromTemplate = useCreateWorkflowFromTemplate();
    const [projectId, setProjectId] = useState('');
    const [choice, setChoice] = useState(templateId);
    // Blank workflows used to be born `manual`, so the only way to run one was
    // the Run now button and per-workflow scheduling went unnoticed. Templates
    // carry their own trigger (Delivery ships `item_ready`), so this only
    // applies to Blank.
    const [trigger, setTrigger] = useState<WorkflowTrigger>('item_ready');

    // A loop workflow is always born Blank: no template has the repo input
    // kind, and it only ever starts from a For-each step, so it has no trigger to pick.
    const loopOnly = inputKind === 'repo';
    const agentsById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
    const pending = createBlank.isPending || createFromTemplate.isPending;
    const error = createBlank.error ?? createFromTemplate.error;
    const selectedTemplate = templates.find((t) => t.id === choice);
    // The template's FULL agent closure, its sub-templates' included. Using
    // the parent graph alone under-reported badly: picking Delivery listed
    // four agents while creating it actually installs ten, the other six
    // belonging to the Build and Test sub-templates.
    const missing = selectedTemplate
        ? templateAgentIds(selectedTemplate, templates).filter((id) => !agentsById.has(id))
        : [];

    async function handleCreate() {
        const wf =
            choice === BLANK
                ? await createBlank.mutateAsync({
                      name: 'Untitled workflow',
                      project_id: projectId,
                      // A loop workflow only ever starts from a For-each step.
                      trigger: inputKind === 'repo' ? 'manual' : trigger,
                      ...(inputKind ? { input_kind: inputKind } : {}),
                      // Same seed the Start inspector uses: the API refuses a
                      // schedule trigger with no preset. The cadence is tuned
                      // afterwards from the header's schedule chip.
                      ...(trigger === 'schedule'
                          ? { schedule_preset: 'daily' as const, schedule_time_of_day: '09:00' }
                          : {}),
                  })
                : await createFromTemplate.mutateAsync({ templateId: choice, projectId });
        onClose();
        navigate(`/workflows/${wf.id}`);
    }

    return (
        <Dialog open={open} onClose={pending ? undefined : onClose} maxWidth="md" fullWidth>
            <DialogTitle sx={{ fontSize: 18, fontWeight: 600, pb: 1 }}>New workflow</DialogTitle>
            <DialogContent
                sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}
            >
                <TextField
                    select
                    label="Project"
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    fullWidth
                    helperText="Workflows run on one project's repository and items."
                >
                    {projects.map((p) => (
                        <MenuItem key={p.id} value={p.id}>
                            {p.name}
                        </MenuItem>
                    ))}
                </TextField>

                <Box
                    role="radiogroup"
                    aria-label="Start from"
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' },
                        gap: 1.5,
                    }}
                >
                    <OptionCard
                        title={loopOnly ? 'Blank loop workflow' : 'Blank'}
                        description={
                            loopOnly
                                ? 'Runs once per repo, started by a For-each step. A Start and an End node; add its steps yourself.'
                                : 'A Start and an End node. Drag agents in and connect them yourself.'
                        }
                        meta={loopOnly ? 'Once per repo · Push + PR' : 'Per Task · Push + PR'}
                        selected={choice === BLANK}
                        onClick={() => setChoice(BLANK)}
                    />
                    {!loopOnly && templates.map((t) => (
                        <OptionCard
                            key={t.id}
                            title={t.name}
                            description={t.description}
                            meta={`${INPUT_KIND_LABEL[t.input_kind]} · ${deliveryLabel(t)}`}
                            selected={choice === t.id}
                            onClick={() => setChoice(t.id)}
                        >
                            <AgentChips
                                ids={templateAgentIds(t, templates)}
                                agentsById={agentsById}
                            />
                        </OptionCard>
                    ))}
                </Box>

                {choice === BLANK && !loopOnly && (
                    <TextField
                        select
                        label="Runs when"
                        value={trigger}
                        onChange={(e) => setTrigger(e.target.value as WorkflowTrigger)}
                        fullWidth
                        helperText="A scheduled or on-ready workflow starts itself; you can change this any time from the workflow's schedule. It stays inactive until you've built its graph."
                    >
                        {WORKFLOW_TRIGGERS.map((t) => (
                            <MenuItem key={t} value={t}>
                                {TRIGGER_LABEL[t]}
                            </MenuItem>
                        ))}
                    </TextField>
                )}

                {missing.length > 0 && (
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        Installs from the marketplace:{' '}
                        {missing.map((id) => agentLabel(id, agentsById)).join(', ')}
                    </Typography>
                )}
                {error && <Alert severity="error">{error.message}</Alert>}
            </DialogContent>
            <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
                <Button variant="outlined" onClick={onClose} disabled={pending}>
                    Cancel
                </Button>
                <Button
                    variant="contained"
                    onClick={() => void handleCreate().catch(() => undefined)}
                    disabled={!projectId || pending}
                    sx={{
                        bgcolor: COLOR.brand.fill,
                        boxShadow: 'none',
                        '&:hover': { bgcolor: COLOR.brand.fillHover, boxShadow: 'none' },
                    }}
                >
                    {pending ? 'Creating…' : 'Create workflow'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
