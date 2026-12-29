// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import { AGENT_CLIS, type ICliModel, type AgentCli } from '@atlas/shared';
import { useCliModels, useRemoveCliModel } from '../../hooks/useCliModels.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { SettingsSection } from './SettingsSection.js';
import { ModelEditModal } from './ModelEditModal.js';
import { useCliAvailability } from '../../hooks/useCliAvailability.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton, SspartIconButton } from '@sspart/ui/button';

import { SspartAlert, SspartSpinner } from '@sspart/ui/feedback';

import { SspartDialog } from '@sspart/ui/overlays';

import { SspartText, SspartPressable } from '@sspart/ui/layout';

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
                <SspartSpinner inline />
            </Box>
        );
    }

    return (
        <Box>
            <Box
                sx={{
                    mb: 2
                }}>
                <SspartAlert icon='info'>List every model you want available to your agents, scoped to the CLI that exposes it. The{' '}<strong>Add Agent</strong>{' '}dialog and per-agent model pickers only show what you've added here.</SspartAlert>
            </Box>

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
                <SspartText weight={600}>
                    {meta.title}
                </SspartText>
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
                <SspartText
                    variant='caption2'
                    tone='secondary'
                    mono
                    as='p'
                    sx={{
                        ml: 'auto'
                    }}>
                    {models.length} model{models.length === 1 ? '' : 's'}
                </SspartText>
            </Box>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mb: 1.5
                }}>
                {meta.sub}
            </SspartText>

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
                            <SspartPressable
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
                                <SspartText variant='body3' weight={600} mono truncate>
                                    {m.model_name}
                                </SspartText>
                                {m.note && (
                                    <SspartText
                                        variant='caption2'
                                        tone='secondary'
                                        truncate
                                        as='p'
                                        sx={{
                                            fontStyle: 'italic',
                                            mt: 0.125
                                        }}>
                                        {m.note}
                                    </SspartText>
                                )}
                            </SspartPressable>
                            <Box
                                sx={{
                                    flexShrink: 0
                                }}>
                                <SspartIconButton
                                    icon={<SspartIcon
                                        name='x'
                                        size={14}
                                        style={{
                                            color: COLOR.text.secondary
                                        }} />}
                                    label={`Remove ${m.model_name}`}
                                    size="small"
                                    onClick={() => setPendingDelete(m)} />
                            </Box>
                        </Box>
                    ))}
                </Box>
            )}

            <Box
                sx={{
                    alignSelf: 'flex-start'
                }}>
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    icon='plus'
                    onClick={openAdd}
                    aria-label={`Add ${meta.title} model`}
                >
                    Add model
                </SspartButton>
            </Box>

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
        <SspartDialog
            open={model !== null}
            onClose={onCancel}
            persistent={busy}
            title='Remove this model?'
            icon='trash'
            description={<>
                <strong>{model?.model_name ?? ''}</strong>{' '}will be removed from{' '}
                {cliLabel}. Only models nothing depends on can be removed — if any agent
                                            or marketplace entry still names this model, the removal is refused and
                                            the reason names what to fix first.
                                        </>}
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onCancel} disabled={busy}>
                    Cancel
                </SspartButton>
                <SspartButton
                    tone='error'
                    onClick={onConfirm}
                    disabled={busy}
                    loading={busy}
                    icon={'trash'}>
                    {busy ? 'Removing…' : 'Delete model'}
                </SspartButton>
            </>} />
    );
}
