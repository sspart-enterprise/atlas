// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect } from 'react';
import type { IRunner } from '@atlas/shared';
import { useRunners } from '../hooks/useRunners.js';
import { SspartAlert } from '@sspart/ui/feedback';

import Box from '@mui/material/Box';
import { SspartSelect } from '@sspart/ui/inputs';

import { TextLink } from './RouterLink.js';

interface RunnerPickerProps {
    value: string;
    onChange: (runnerId: string) => void;
    disabled?: boolean;
    /** The project's required tools: a runner without one is marked (a warning, not a block). */
    requiredTools?: string[];
}

/**
 * Which of my runners hosts a terminal. Lists my online
 * runners and picks the first; with none online it says how to start one,
 * and the caller keeps its Start button disabled (`value` stays empty).
 */
export function RunnerPicker({ value, onChange, disabled = false, requiredTools = [] }: RunnerPickerProps) {
    const { data: runners, isLoading } = useRunners('mine');
    const online = (runners ?? []).filter((r) => r.status === 'online' && !r.revoked_at);
    const missing = (r: IRunner) => requiredTools.filter((t) => !r.capabilities?.tools || !Object.hasOwn(r.capabilities.tools, t));
    const picked = online.find((r) => r.id === value);
    const pickedMissing = picked ? missing(picked) : [];

    useEffect(() => {
        const first = online[0];
        if (!online.some((r) => r.id === value)) onChange(first?.id ?? '');
    }, [online, value, onChange]);

    if (isLoading) return null;
    if (online.length === 0) {
        return (
            <Box
                sx={{
                    mb: 1.5
                }}>
                <SspartAlert tone="warning">No runner online. Start{' '}<code>atlas-runner run</code>{' '}on your machine, or{' '}
                    <TextLink to="/runners">
                        add a runner
                    </TextLink>.
                                </SspartAlert>
            </Box>
        );
    }
    return (
        <Box sx={{ mb: 1.5 }}>
            <SspartSelect
                label="Runner"
                value={value}
                disabled={disabled}
                hint={picked && pickedMissing.length > 0
                    ? `${picked.name} lacks ${pickedMissing.join(', ')}: setup steps that need them will fail there.`
                    : 'The terminal runs on this machine, with its git, gh and CLI logins.'}
                onChange={onChange}
                options={online.map((r) => (
                    ({
                        value: r.id,
                        label: `${r.name}${r.hostname ? ` (${r.hostname})` : ''}${missing(r).length > 0 ? ` (missing ${missing(r).join(', ')})` : ''}`
                    })
                ))} />
        </Box>
    );
}
