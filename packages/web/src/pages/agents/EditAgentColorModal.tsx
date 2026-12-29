// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useState } from 'react';
import type { IAgent } from '@atlas/shared';
import { useUpdateAgent } from '../../hooks/useAgents.js';
import { useToast } from '../../hooks/useToast.js';
import { AccentColorPicker } from '../settings/AccentColorPicker.js';
import { SspartButton } from '@sspart/ui/button';
import { SspartDialog } from '@sspart/ui/overlays';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    open: boolean;
    agent: IAgent;
    onClose: () => void;
}

export function EditAgentColorModal({ open, agent, onClose }: Props) {
    const updateAgent = useUpdateAgent();
    const toast = useToast();
    const [color, setColor] = useState(agent.accent_color);

    useEffect(() => {
        if (open) setColor(agent.accent_color);
    }, [open, agent.accent_color]);

    function handleSave() {
        if (color === agent.accent_color) {
            onClose();
            return;
        }
        updateAgent.mutate(
            { id: agent.id, data: { accent_color: color } },
            {
                onSuccess: () => {
                    toast.show({ message: 'Accent color updated' });
                    onClose();
                },
                onError: (e) =>
                    toast.show({
                        message: 'Could not update color',
                        detail: (e as Error).message,
                    }),
            }
        );
    }

    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            title='Edit accent color'
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>
                    Cancel
                </SspartButton>
                <SspartButton onClick={handleSave} disabled={updateAgent.isPending}>
                    {updateAgent.isPending ? 'Saving…' : 'Save'}
                </SspartButton>
            </>}>
            <SspartText
                variant='caption'
                tone='secondary'
                as='p'
                sx={{
                    mb: 1.5
                }}>
                The accent appears on this agent&apos;s avatar, card border, and chip across the
                app.
            </SspartText>
            <AccentColorPicker value={color} onChange={setColor} />
        </SspartDialog>
    );
}
