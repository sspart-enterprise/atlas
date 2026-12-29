// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useState } from 'react';
import type { IRunner } from '@atlas/shared';
import { SspartButton } from '@sspart/ui/button';
import { SspartAlert } from '@sspart/ui/feedback';
import { SspartTextField } from '@sspart/ui/inputs';
import { SspartStack } from '@sspart/ui/layout';
import { SspartDialog } from '@sspart/ui/overlays';
import { useUpdateRunner } from '../hooks/useRunners.js';
import { RUNNER_LABELS_HELP, RUNNER_LABELS_RULE, formatRunnerLabels, parseRunnerLabels, runnerLabelsValid } from '../utils/runnerLabels.js';

/** Org admins only: labels steer workflows to this runner; Tasks at once is `max_parallel_jobs`. */
export function EditRunnerDialog({ r, onClose }: { r: IRunner; onClose: () => void }) {
    const update = useUpdateRunner();
    const [labelsText, setLabelsText] = useState(formatRunnerLabels(r.labels));
    const [slots, setSlots] = useState(String(r.max_parallel_jobs));
    const labels = parseRunnerLabels(labelsText);
    const labelsBad = !runnerLabelsValid(labels);
    const n = Number(slots);
    const slotsBad = !Number.isInteger(n) || n < 1 || n > 32;
    return (
        <SspartDialog
            open
            onClose={onClose}
            title={<>Edit runner{' '}{r.name}</>}
            size="xs"
            actions={<>
                <SspartButton tone='neutral' variant='ghost' onClick={onClose}>Cancel</SspartButton>
                <SspartButton
                    disabled={labelsBad || slotsBad || update.isPending}
                    onClick={() => update.mutate({ id: r.id, data: { labels, max_parallel_jobs: n } }, { onSuccess: onClose })}>
                    Save
                </SspartButton>
            </>}>
            <SspartStack spacing={1} sx={{ pt: 0.5 }}>
                {update.error && <SspartAlert tone="error">{update.error.message}</SspartAlert>}
                <SspartTextField
                    label="Labels"
                    value={labelsText}
                    error={labelsBad ? RUNNER_LABELS_RULE : null}
                    hint={RUNNER_LABELS_HELP}
                    onChange={setLabelsText} />
                <SspartTextField
                    label="Tasks at once"
                    type="number"
                    value={slots}
                    error={slotsBad ? 'A whole number from 1 to 32' : null}
                    hint='Queued Tasks this runner works on at the same time'
                    onChange={setSlots}
                    min={1}
                    max={32}
                    step={1} />
            </SspartStack>
        </SspartDialog>
    );
}
