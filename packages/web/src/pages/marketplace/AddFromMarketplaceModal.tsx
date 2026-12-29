// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import type { IMarketplaceAgentSummary } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { CliUnavailableAlert } from '../../components/CliUnavailableAlert.js';
import { useMarketplaceAgentFull } from '../../hooks/useMarketplace.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartTextField } from '@sspart/ui/inputs';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    open: boolean;
    onClose: () => void;
    agent: IMarketplaceAgentSummary;
    installing: boolean;
    onConfirm: (slug: string) => void;
    /** Set by the parent after a 409 SLUG_TAKEN — pre-fills the rename input
     *  with the server's suggested alternate slug. When null, the modal is in
     *  "default slug" state (no rename needed yet). */
    slugTaken?: { conflictingId: string; suggestedId: string } | null;
}

export function AddFromMarketplaceModal({
    open,
    onClose,
    agent,
    installing,
    onConfirm,
    slugTaken,
}: Props) {
    const [slug, setSlug] = useState(agent.id);

    // Reset slug to default whenever the modal opens fresh, or pre-fill the
    // suggested slug when the parent flips into the slug-taken state.
    useEffect(() => {
        if (!open) return;
        setSlug(slugTaken?.suggestedId ?? agent.id);
    }, [open, agent.id, slugTaken?.suggestedId]);

    const isRename = slugTaken != null;
    const trimmed = slug.trim();
    const busy = installing;
    const canSubmit = trimmed.length > 0 && !busy;

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            title={<>Add{' '}{agent.name}{' '}to your agents</>}
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose} disabled={busy}>
                    Cancel
                </SspartButton>
                <SspartButton onClick={() => onConfirm(trimmed)} disabled={!canSubmit}>
                    {busy ? 'Adding…' : isRename ? 'Install at new slug' : 'Add to my agents'}
                </SspartButton>
            </>}>
            <SspartText
                variant='body3'
                tone='secondary'
                sx={{
                    mb: 1.5
                }}>
                A fresh copy of the catalog entry will be created in your local agents. You can
                edit prompts, settings, and checklists after install — your changes never go
                back to the marketplace.
            </SspartText>
            <InstallHints agentId={agent.id} />
            {isRename ? (
                <Box
                    sx={{
                        p: 1.25,
                        borderRadius: 1.5,
                        bgcolor: COLOR.warning.bg,
                        border: `1px solid ${COLOR.warning.text}`,
                        mb: 1.5,
                    }}
                >
                    <SspartText
                        variant='body3'
                        tone='warning'
                        weight={500}
                        sx={{
                            mb: 1
                        }}>
                        <code>{slugTaken!.conflictingId}</code>{' '}is already in use locally (likely a previously-installed or detached copy). Pick a different slug for this fresh copy — the existing local agent stays untouched.</SspartText>
                    <SspartTextField
                        label="New slug"
                        value={slug}
                        autoFocus
                        hint="Kebab-case, unique across your local agents."
                        onChange={setSlug} />
                </Box>
            ) : (
                <Box
                    sx={{
                        p: 1.25,
                        borderRadius: 1.5,
                        // Use the theme `cloud` token so the surface flips
                        // correctly between light (#F0F0F0) and dark
                        // (#1F1F1F). The previous hardcoded `#F8F9FB`
                        // stayed light in dark mode and rendered as a
                        // bright rectangle inside the modal chrome.
                        bgcolor: COLOR.neutral.bg,
                        border: `1px solid ${COLOR.border.base}`,
                        fontSize: 13,
                        mb: 1.5,
                    }}
                >
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                        <SspartText variant='caption' tone='secondary' as='p'>
                            local slug
                        </SspartText>
                        <SspartText variant='caption' mono as='p'>
                            {agent.id}
                        </SspartText>
                    </Box>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                        <SspartText variant='caption' tone='secondary' as='p'>
                            catalog version
                        </SspartText>
                        <SspartText variant='caption' mono as='p'>
                            v{agent.version}
                        </SspartText>
                    </Box>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                        <SspartText variant='caption' tone='secondary' as='p'>
                            kind
                        </SspartText>
                        <SspartText variant='caption' mono as='p'>
                            {agent.kind_slug}
                        </SspartText>
                    </Box>
                </Box>
            )}
        </SspartDialog>
    );
}

// Mounted only while the dialog is open, so closed modals on every catalog
// card don't fetch the full entry.
function InstallHints({ agentId }: { agentId: string }) {
    const { data: full } = useMarketplaceAgentFull(agentId);
    return <CliUnavailableAlert cli={full?.agent.cli} beforeInstall sx={{ mb: 1.5 }} />;
}
