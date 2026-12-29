// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import type { IAssistantUsageRow } from '@atlas/shared';
import { useAssistantUsage } from '../../hooks/useChat.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { BucketBars } from '../analytics/_charts.js';
import { SettingsSection } from '../settings/SettingsSection.js';
import { SspartSelect } from '@sspart/ui/inputs';

import { SspartSimpleTable } from '@sspart/ui/simple-table';
import { SspartText } from '@sspart/ui/layout';

// ADR 0052 — what the assistant costs: tokens per day, and per person with
// dollars for Claude models (other providers show tokens only).

interface IPerson {
    name: string;
    tokens: number;
    peak: number;
    cost: number | null;
}

function byPerson(rows: IAssistantUsageRow[]): IPerson[] {
    const people = new Map<string, IPerson>();
    for (const r of rows) {
        const tokens = r.input_tokens + r.output_tokens;
        const p = people.get(r.user_id) ?? { name: r.name, tokens: 0, peak: 0, cost: 0 };
        p.tokens += tokens;
        p.peak = Math.max(p.peak, tokens);
        p.cost = p.cost === null || r.cost_usd === null ? null : p.cost + r.cost_usd;
        people.set(r.user_id, p);
    }
    return [...people.values()].sort((a, b) => b.tokens - a.tokens);
}

function byDay(rows: IAssistantUsageRow[]): Array<{ label: string; input: number; output: number }> {
    const days = new Map<string, { label: string; input: number; output: number }>();
    for (const r of rows) {
        const d = days.get(r.day) ?? { label: r.day, input: 0, output: 0 };
        d.input += r.input_tokens;
        d.output += r.output_tokens;
        days.set(r.day, d);
    }
    return [...days.values()].sort((a, b) => (a.label < b.label ? -1 : 1));
}

const fmt = (n: number) => n.toLocaleString('en-US');

export function UsageSection({ dailyLimit }: { dailyLimit: number | null }) {
    const [days, setDays] = useState(30);
    const { data = [] } = useAssistantUsage(days);
    const people = useMemo(() => byPerson(data), [data]);
    const series = useMemo(() => byDay(data), [data]);

    return (
        <SettingsSection
            title="Usage"
            subtitle="Tokens the assistant used, as the provider reported them. Dollar figures are list prices for Claude models."
            rightAdornment={
                <SspartSelect
                    label="Period"
                    value={days}
                    onChange={(v) => setDays(Number(v))}
                    options={[{
                        value: 7,
                        label: '7 days'
                    }, {
                        value: 30,
                        label: '30 days'
                    }, {
                        value: 90,
                        label: '90 days'
                    }]} />
            }
        >
            {data.length === 0 ? (
                <SspartText
                    tone='secondary'
                >
                    No assistant use in this period.
                </SspartText>
            ) : (
                <>
                    <BucketBars
                        label="Tokens per day"
                        rows={series}
                        series={[
                            { key: 'input', name: 'Input tokens', color: 'input' },
                            { key: 'output', name: 'Output tokens', color: 'output' },
                        ]}
                        format={fmt}
                        height={220}
                    />
                    <Box sx={{ mt: 1.5 }}>
                        <SspartSimpleTable
                            label="Usage by person"
                            rows={people}
                            getRowId={(p) => p.name}
                            columns={[
                                { field: 'name', header: 'Person' },
                                { field: 'tokens', header: 'Tokens', align: 'right', render: (p) => fmt(p.tokens) },
                                {
                                    field: 'peak',
                                    header: 'Busiest day',
                                    align: 'right',
                                    render: (p) =>
                                        `${fmt(p.peak)}${dailyLimit ? ` (${Math.round((p.peak / dailyLimit) * 100)}% of the cap)` : ''}`,
                                },
                                { field: 'cost', header: 'Cost', align: 'right', render: (p) => formatCostUsd(p.cost) },
                            ]}
                        />
                    </Box>
                </>
            )}
        </SettingsSection>
    );
}
