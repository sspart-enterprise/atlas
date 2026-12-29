// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import type { AgentCli, ICliModel } from '@atlas/shared';
import { SspartSelect } from '@sspart/ui/inputs';
import { useCliModels } from '../hooks/useCliModels.js';

interface Props {
    cli: AgentCli;
    value: string;
    onChange: (next: string) => void;
    /** Show the label; without it the field is still named "Model" for screen readers. */
    showLabel?: boolean | undefined;
}

/** Registry order for one CLI; the first entry is that CLI's default model. */
export function modelsForCli(all: ICliModel[], cli: AgentCli): ICliModel[] {
    return all
        .filter((m) => m.cli === cli)
        .sort((a, b) => a.sort_order - b.sort_order || a.model_name.localeCompare(b.model_name));
}

export function ModelSelect({ cli, value, onChange, showLabel = false }: Props) {
    const { data: allModels = [] } = useCliModels();
    const models = modelsForCli(allModels, cli);
    const known = models.some((m) => m.model_name === value);

    return (
        // A model's note is a sentence; SspartSelect would run it under the arrow.
        <Box sx={{ '& .MuiSelect-select span': { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }}>
            <SspartSelect
                {...(showLabel ? { label: 'Model' } : { 'aria-label': 'Model' })}
                value={models.length > 0 ? value : ''}
                onChange={onChange}
                options={[
                    ...(models.length === 0 || !value
                        ? [
                              {
                                  value: '',
                                  label:
                                      models.length > 0
                                          ? 'Pick a model…'
                                          : 'No models registered for this CLI',
                                  disabled: true,
                              },
                          ]
                        : []),
                    ...models.map((m) => ({
                        value: m.model_name,
                        label: m.note ? `${m.model_name} · ${m.note}` : m.model_name,
                    })),
                    ...(models.length > 0 && value && !known
                        ? [{ value, label: `${value} · current (not in registry)`, disabled: true }]
                        : []),
                ]}
            />
        </Box>
    );
}
