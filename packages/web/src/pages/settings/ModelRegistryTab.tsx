import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import IconButton from '@mui/material/IconButton';
import Alert from '@mui/material/Alert';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import CloseRounded from '@mui/icons-material/CloseRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import InfoOutlined from '@mui/icons-material/InfoOutlined';
import AddRounded from '@mui/icons-material/AddRounded';
import { AGENT_CLIS, type ICliModel, type AgentCli } from '@atlas/shared';
import { useCliModels, useRemoveCliModel } from '../../hooks/useCliModels.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { FormHeading } from '../../components/FormHeading.js';
import { SettingsSection } from './SettingsSection.js';
import { ModelEditModal } from './ModelEditModal.js';
import { useCliAvailability } from '../../hooks/useCliAvailability.js';

const MONO = '"JetBrains Mono", monospace';

const CLI_META: Record<AgentCli, { title: string; sub: string; chip: string }> = {
    claude: {
        title: 'Claude CLI',
        sub: "Anthropic Claude Code. Auth comes from your machine's `claude` install.",
        chip: 'cli · claude',
    },
    copilot: {
        title: 'GitHub Copilot CLI',
        sub: 'GitHub Copilot CLI. Auth comes from `gh auth login` on this machine.',
        chip: 'cli · copilot',
    },
    ollama: {
        title: 'Ollama',
        sub: 'Claude Code pointed at your local Ollama server — free, no account. Models must be pulled with `ollama pull` first.',
        chip: 'cli · ollama',
    },
    codex: {
        title: 'OpenAI Codex CLI',
        sub: "OpenAI Codex. Auth comes from `codex login` on the runner's machine.",
        chip: 'cli · codex',
    },
    gemini: {
        title: 'Gemini CLI',
        sub: "Google's Gemini CLI. Auth comes from `gemini` login or GEMINI_API_KEY on the runner's machine.",
        chip: 'cli · gemini',
    },
    opencode: {
        title: 'OpenCode',
        sub: "OpenCode. Models are provider/model ids; auth comes from `opencode auth login` or the provider's own key on the runner's machine.",
        chip: 'cli · opencode',
    },
};

export function ModelRegistryTab() {
    const { data: models = [], isLoading } = useCliModels();
    const modelsByCli = useMemo(() => {
        const grouped = Object.fromEntries(
            AGENT_CLIS.map((cli) => [cli, [] as ICliModel[]])
        ) as Record<AgentCli, ICliModel[]>;
        for (const m of models) grouped[m.cli]?.push(m);
        return grouped;
    }, [models]);

    if (isLoading) {
        return (
            <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={24} sx={{ color: COLOR.brand.fg }} />
            </Box>
        );
    }

    return (
        <Box>
            <Alert
                icon={<InfoOutlined sx={{ color: COLOR.brand.fg }} />}
                sx={{
                    mb: 2,
                    bgcolor: COLOR.neutral.bg,
                    color: COLOR.text.primary,
                    border: `1px solid rgba(0,122,201,.12)`,
                    '& .MuiAlert-message': { fontSize: 12 },
                }}
            >
                List every model you want available to your agents, scoped to the CLI that exposes
                it. The <strong>Add Agent</strong> dialog and per-agent model pickers only show what
                you&apos;ve added here.
            </Alert>

            {AGENT_CLIS.map((cli) => (
                <CliCard key={cli} cli={cli} models={modelsByCli[cli]} />
            ))}
        </Box>
    );
}

function CliCard({ cli, models }: { cli: AgentCli; models: ICliModel[] }) {
    const meta = CLI_META[cli];
    // The dot is install status, not branding: red read as "broken" on a
    // CLI whose runs were working.
    const { data: availability } = useCliAvailability();
    const installed = availability?.find((a) => a.cli === cli)?.available;
    const dot =
        installed === undefined
            ? { color: COLOR.text.secondary, label: 'Checking install' }
            : installed
              ? { color: COLOR.success.fg, label: 'Installed' }
              : { color: COLOR.error.fg, label: 'Not installed' };
    const toast = useToast();
    const remove = useRemoveCliModel();
    const [modalOpen, setModalOpen] = useState(false);
    const [editing, setEditing] = useState<ICliModel | null>(null);
    const [pendingDelete, setPendingDelete] = useState<ICliModel | null>(null);

    function openAdd() {
        setEditing(null);
        setModalOpen(true);
    }

    function openEdit(model: ICliModel) {
        setEditing(model);
        setModalOpen(true);
    }

    function confirmDelete() {
        if (!pendingDelete) return;
        const model = pendingDelete;
        remove.mutate(model.id, {
            onSuccess: () => {
                toast.show({ message: 'Model removed', detail: model.model_name });
                setPendingDelete(null);
            },
            onError: (err) => {
                // A 409 here is the guard refusing to strand agents or
                // marketplace entries on a model that no longer exists.
                // Silently closing the dialog made it look like a success.
                toast.show({
                    message: "Couldn't remove the model",
                    detail: err instanceof Error ? err.message : String(err),
                });
                setPendingDelete(null);
            },
        });
    }

    return (
        <SettingsSection sx={{ pt: 2 }}>
            <Box
                sx={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 1,
                    mb: 1.5,
                }}
            >
                <Box
                    role="img"
                    aria-label={dot.label}
                    title={dot.label}
                    sx={{ width: 8, height: 8, borderRadius: '50%', background: dot.color }}
                />
                <Typography sx={{ fontSize: 14, fontWeight: 600, color: COLOR.text.primary }}>
                    {meta.title}
                </Typography>
                <Box
                    sx={{
                        fontFamily: MONO,
                        fontSize: 10,
                        fontWeight: 600,
                        px: 0.5,
                        py: 0.125,
                        bgcolor: COLOR.neutral.bg,
                        color: COLOR.text.secondary,
                        borderRadius: '4px',
                    }}
                >
                    {meta.chip}
                </Box>
                <Typography
                    sx={{
                        fontFamily: MONO,
                        fontSize: 11,
                        color: COLOR.text.secondary,
                        ml: 'auto',
                    }}
                >
                    {models.length} model{models.length === 1 ? '' : 's'}
                </Typography>
            </Box>
            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mb: 1.5 }}>
                {meta.sub}
            </Typography>

            {models.length > 0 && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, mb: 1.5 }}>
                    {models.map((m) => (
                        <Box
                            key={m.id}
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1,
                                px: 1.5,
                                py: 1,
                                border: `1px solid ${COLOR.border.base}`,
                                borderRadius: '8px',
                                bgcolor: COLOR.bg.elevated,
                                cursor: 'pointer',
                                transition: 'background 120ms ease',
                                '&:hover': { background: COLOR.neutral.bg },
                            }}
                        >
                            {/* The name + note is the edit button; the row itself is a
                                plain container so Remove isn't a button inside a button
                                (axe nested-interactive) and Edit is reachable by Tab. */}
                            <ButtonBase
                                onClick={() => openEdit(m)}
                                aria-label={`Edit ${m.model_name}`}
                                sx={{
                                    flex: 1,
                                    minWidth: 0,
                                    display: 'block',
                                    textAlign: 'left',
                                    borderRadius: '4px',
                                }}
                            >
                                <Typography
                                    sx={{
                                        fontFamily: MONO,
                                        fontSize: 13,
                                        fontWeight: 600,
                                        color: COLOR.text.primary,
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    {m.model_name}
                                </Typography>
                                {m.note && (
                                    <Typography
                                        sx={{
                                            fontSize: 11,
                                            fontStyle: 'italic',
                                            color: COLOR.text.secondary,
                                            mt: 0.125,
                                            lineHeight: 1.4,
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                            whiteSpace: 'nowrap',
                                        }}
                                    >
                                        {m.note}
                                    </Typography>
                                )}
                            </ButtonBase>
                            <IconButton
                                size="small"
                                onClick={() => setPendingDelete(m)}
                                aria-label={`Remove ${m.model_name}`}
                                sx={{ flexShrink: 0 }}
                            >
                                <CloseRounded sx={{ fontSize: 14, color: COLOR.text.secondary }} />
                            </IconButton>
                        </Box>
                    ))}
                </Box>
            )}

            <Button
                variant="outlined"
                startIcon={<AddRounded sx={{ fontSize: 16 }} />}
                onClick={openAdd}
                aria-label={`Add ${meta.title} model`}
                sx={{
                    textTransform: 'none',
                    fontWeight: 500,
                    alignSelf: 'flex-start',
                }}
            >
                Add model
            </Button>

            <ModelEditModal
                open={modalOpen}
                onClose={() => setModalOpen(false)}
                cli={cli}
                cliLabel={meta.title}
                model={editing}
            />

            <ConfirmRemoveModelDialog
                model={pendingDelete}
                busy={remove.isPending}
                onCancel={() => setPendingDelete(null)}
                onConfirm={confirmDelete}
            />
        </SettingsSection>
    );
}

function ConfirmRemoveModelDialog({
    model,
    busy,
    onCancel,
    onConfirm,
}: {
    model: ICliModel | null;
    busy: boolean;
    onCancel: () => void;
    onConfirm: () => void;
}) {
    const cliLabel = model ? CLI_META[model.cli].title : '';

    return (
        <Dialog
            aria-labelledby="remove-model-title"
            open={model !== null}
            onClose={busy ? undefined : onCancel}
            maxWidth="xs"
            fullWidth
            slotProps={{
                paper: { sx: { borderRadius: '12px', m: 1 } },
            }}
        >
            <Box sx={{ p: 2.5 }}>
                <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, mb: 2 }}>
                    <Box
                        sx={{
                            width: 32,
                            height: 32,
                            borderRadius: '8px',
                            bgcolor: 'rgba(220,38,38,0.12)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                        }}
                    >
                        <DeleteOutlineRounded sx={{ color: COLOR.error.fg, fontSize: 20 }} />
                    </Box>
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                        <FormHeading id="remove-model-title">Remove this model?</FormHeading>
                        <Typography sx={{ fontSize: 13, color: COLOR.text.secondary, mt: 0.25 }}>
                            <strong>{model?.model_name ?? ''}</strong> will be removed from{' '}
                            {cliLabel}. Only models nothing depends on can be removed — if any agent
                            or marketplace entry still names this model, the removal is refused and
                            the reason names what to fix first.
                        </Typography>
                    </Box>
                    <IconButton size="small" onClick={onCancel} disabled={busy} aria-label="Close">
                        <CloseRounded fontSize="small" />
                    </IconButton>
                </Box>

                <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
                    <Button onClick={onCancel} disabled={busy} sx={{ textTransform: 'none' }}>
                        Cancel
                    </Button>
                    <Button
                        onClick={onConfirm}
                        disabled={busy}
                        variant="contained"
                        color="error"
                        startIcon={
                            busy ? (
                                <CircularProgress size={14} color="inherit" />
                            ) : (
                                <DeleteOutlineRounded />
                            )
                        }
                        sx={{ textTransform: 'none', fontWeight: 600 }}
                    >
                        {busy ? 'Removing…' : 'Delete model'}
                    </Button>
                </Box>
            </Box>
        </Dialog>
    );
}
