// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import Box from '@mui/material/Box';
import type { IWorkflow } from '@atlas/shared';
import { api } from '../../api/api.js';
import { usePublishWorkflow, useUpgradeWorkflow } from '../../hooks/useWorkflows.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { INPUT_KIND_LABEL, deliveryLabel, triggerLabel } from './labels.js';
import { WorkflowScheduleDialog } from './WorkflowScheduleDialog.js';
import { Breadcrumb } from '../../components/Breadcrumb.js';
import { PAGE_TITLE_SX } from '../../components/PageHeader.js';
import { SspartIcon } from '@sspart/ui/icon';
import { iconFor } from '../../theme/icons.js';

import { SspartButton, SspartIconButton } from '@sspart/ui/button';
import { SspartTooltip } from '@sspart/ui/feedback';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    workflow: IWorkflow;
    projectName: string;
    dirty: boolean;
    saveDisabled: boolean;
    saving: boolean;
    runDisabledReason: string | null;
    onSave: () => void;
    onRun: () => void;
    onDelete: () => void;
    /** Omitted on surfaces with no draft to edit; the schedule then reads flat. */
    onScheduleChange?: ((patch: Partial<IWorkflow>) => void) | undefined;
    /** Editing is the workflow's project admins' (org admins' for an org workflow). */
    canEdit?: boolean | undefined;
    /** Marketplace publish is an org-admin move. */
    canPublish?: boolean | undefined;
    /** Starting a run needs a member of the workflow's project. */
    canRun?: boolean | undefined;
}

function Icon({ name }: { name: string }) {
    return <SspartIcon name={iconFor(name)} size={18} />;
}

export function WorkflowHeader({
    workflow: wf,
    projectName,
    dirty,
    saveDisabled,
    saving,
    runDisabledReason,
    onSave,
    onRun,
    onDelete,
    onScheduleChange,
    canEdit = true,
    canPublish = true,
    canRun = true,
}: Props) {
    const active = wf.status === 'active';
    const [scheduleOpen, setScheduleOpen] = useState(false);
    const toast = useToast();
    const publish = usePublishWorkflow();
    const upgrade = useUpgradeWorkflow();

    // Pulling the source again replaces the graph, so it stays an explicit
    // action with its own confirmation copy. The automatic path (import) only
    // upgrades a workflow nobody has edited since it was pulled.
    async function handleUpgrade() {
        try {
            await upgrade.mutateAsync(wf.id);
            toast.show({ message: 'Upgraded from the marketplace' });
        } catch (err) {
            toast.show({
                message: 'Could not upgrade workflow',
                detail: err instanceof Error ? err.message : String(err),
            });
        }
    }

    async function handlePublish() {
        try {
            const entry = await publish.mutateAsync(wf.id);
            toast.show({
                message:
                    entry.published_at === entry.updated_at
                        ? 'Saved to your marketplace'
                        : 'Updated in your marketplace',
            });
        } catch (err) {
            toast.show({
                message: 'Could not publish workflow',
                detail: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return (
        <Box
            sx={{
                display: 'flex',
                alignItems: 'flex-end',
                justifyContent: 'space-between',
                gap: 1.5,
                flexWrap: 'wrap',
                mb: 1.5,
            }}
        >
            <Box sx={{ minWidth: 0 }}>
                <Breadcrumb
                    items={[
                        { label: 'Workflows', href: '/workflows' },
                        { label: wf.name || 'Untitled workflow' },
                    ]}
                />
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
                    <SspartText
                        variant='h3'
                        truncate
                        as='h1'
                        sx={{
                            ...PAGE_TITLE_SX
                        }}>
                        {wf.name || 'Untitled workflow'}
                    </SspartText>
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
                            background: active ? COLOR.success.bg : COLOR.neutral.bg,
                            color: active ? COLOR.success.text : COLOR.text.secondary,
                            flexShrink: 0,
                        }}
                    >
                        {active ? 'Active' : 'Inactive'}
                    </Box>
                    {dirty && (
                        <SspartText
                            variant='caption'
                            tone='warning'
                            as='p'
                            sx={{
                                flexShrink: 0
                            }}>
                            Unsaved changes
                        </SspartText>
                    )}
                </Box>
                <SspartText
                    variant='body3'
                    tone='secondary'
                    sx={{
                        mt: 0.5
                    }}>
                    {projectName} · {INPUT_KIND_LABEL[wf.input_kind]} ·{' '}
                    {onScheduleChange && wf.input_kind !== 'sub_task' && wf.input_kind !== 'repo' ? (
                        <Box
                            component="button"
                            type="button"
                            onClick={() => setScheduleOpen(true)}
                            sx={{
                                font: 'inherit',
                                color: 'inherit',
                                background: 'none',
                                border: 'none',
                                p: 0,
                                cursor: 'pointer',
                                textDecoration: 'underline',
                                textDecorationStyle: 'dotted',
                                textUnderlineOffset: 3,
                                '&:hover': { color: COLOR.text.primary },
                            }}
                        >
                            {triggerLabel(wf)}
                        </Box>
                    ) : (
                        triggerLabel(wf)
                    )}{' '}
                    · {deliveryLabel(wf)}
                </SspartText>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                {canEdit && (
                    <SspartButton
                        onClick={onSave}
                        disabled={saveDisabled || saving}
                        icon={<Icon name="save" />}>
                        {saving ? 'Saving…' : 'Save'}
                    </SspartButton>
                )}
                {canRun && (
                    <SspartTooltip title={runDisabledReason ?? ''}>
                        <Box component="span">
                            <SspartButton
                                tone='neutral'
                                variant='outline'
                                onClick={onRun}
                                disabled={runDisabledReason !== null}
                                icon={<Icon name="play_arrow" />}
                            >
                                Run now
                            </SspartButton>
                        </Box>
                    </SspartTooltip>
                )}
                {canEdit && wf.upgrade_available && (
                    <SspartTooltip title="This workflow's marketplace source has a newer version">
                        <Box component="span">
                            <SspartButton
                                onClick={() => void handleUpgrade()}
                                disabled={upgrade.isPending}
                                icon={<Icon name="upgrade" />}>
                                {upgrade.isPending ? 'Upgrading…' : 'Upgrade available'}
                            </SspartButton>
                        </Box>
                    </SspartTooltip>
                )}
                <SspartTooltip title={dirty ? 'Save your changes before exporting' : ''}>
                    <Box component="span">
                        <SspartButton
                            tone='neutral'
                            variant='outline'
                            href={api.workflows.exportZipUrl(wf.id)}
                            disabled={dirty}
                            icon={<Icon name="download" />}
                        >
                            Export
                        </SspartButton>
                    </Box>
                </SspartTooltip>
                {canEdit && canPublish && (
                    <SspartTooltip
                        title={
                            dirty
                                ? 'Save your changes before publishing'
                                : 'Lists it in your own marketplace on this Atlas. Nothing leaves this machine.'
                        }>
                        <Box component="span">
                            <SspartButton
                                tone='neutral'
                                variant='outline'
                                onClick={() => void handlePublish()}
                                disabled={dirty || publish.isPending}
                                icon={<Icon name="storefront" />}
                            >
                                {publish.isPending ? 'Publishing…' : 'Publish'}
                            </SspartButton>
                        </Box>
                    </SspartTooltip>
                )}
                {canEdit && (
                    <SspartIconButton icon={<Icon name="delete" />} label="Delete workflow" onClick={onDelete} />
                )}
            </Box>
            {onScheduleChange && (
                <WorkflowScheduleDialog
                    open={scheduleOpen}
                    workflow={wf}
                    onChange={onScheduleChange}
                    onClose={() => setScheduleOpen(false)}
                />
            )}
        </Box>
    );
}
