import { useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import {
    Bar,
    BarChart,
    CartesianGrid,
    Legend,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from 'recharts';
import type { IAssistantUsageRow } from '@atlas/shared';
import { useAssistantUsage } from '../../hooks/useChat.js';
import { formatCostUsd } from '../../utils/formatCost.js';
import { AXIS_TICK, CHART_COLORS, LEGEND_PROPS, TOOLTIP_STYLE } from '../analytics/_chrome.js';
import { SettingsSection } from '../settings/SettingsSection.js';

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

function byDay(rows: IAssistantUsageRow[]): Array<{ day: string; input: number; output: number }> {
    const days = new Map<string, { day: string; input: number; output: number }>();
    for (const r of rows) {
        const d = days.get(r.day) ?? { day: r.day, input: 0, output: 0 };
        d.input += r.input_tokens;
        d.output += r.output_tokens;
        days.set(r.day, d);
    }
    return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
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
                <TextField
                    select
                    size="small"
                    label="Period"
                    value={days}
                    onChange={(e) => setDays(Number(e.target.value))}
                >
                    <MenuItem value={7}>7 days</MenuItem>
                    <MenuItem value={30}>30 days</MenuItem>
                    <MenuItem value={90}>90 days</MenuItem>
                </TextField>
            }
        >
            {data.length === 0 ? (
                <Typography
                    sx={{
                        color: 'text.secondary',
                    }}
                >
                    No assistant use in this period.
                </Typography>
            ) : (
                <>
                    <Box sx={{ height: 220 }}>
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart
                                data={series}
                                margin={{ top: 4, right: 16, left: 0, bottom: 0 }}
                            >
                                <CartesianGrid stroke={CHART_COLORS.grid} vertical={false} />
                                <XAxis
                                    dataKey="day"
                                    tick={AXIS_TICK}
                                    axisLine={false}
                                    tickLine={false}
                                />
                                <YAxis
                                    tick={AXIS_TICK}
                                    axisLine={false}
                                    tickLine={false}
                                    width={64}
                                    tickFormatter={fmt}
                                />
                                <Tooltip {...TOOLTIP_STYLE} formatter={(v) => fmt(Number(v))} />
                                <Legend {...LEGEND_PROPS} />
                                <Bar
                                    dataKey="input"
                                    name="Input tokens"
                                    stackId="t"
                                    fill={CHART_COLORS.input}
                                    maxBarSize={22}
                                />
                                <Bar
                                    dataKey="output"
                                    name="Output tokens"
                                    stackId="t"
                                    fill={CHART_COLORS.output}
                                    radius={[4, 4, 0, 0]}
                                    maxBarSize={22}
                                />
                            </BarChart>
                        </ResponsiveContainer>
                    </Box>
                    <Table size="small" aria-label="Usage by person" sx={{ mt: 1.5 }}>
                        <TableHead>
                            <TableRow>
                                <TableCell>Person</TableCell>
                                <TableCell align="right">Tokens</TableCell>
                                <TableCell align="right">Busiest day</TableCell>
                                <TableCell align="right">Cost</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {people.map((p) => (
                                <TableRow key={p.name}>
                                    <TableCell>{p.name}</TableCell>
                                    <TableCell align="right">{fmt(p.tokens)}</TableCell>
                                    <TableCell align="right">
                                        {fmt(p.peak)}
                                        {dailyLimit
                                            ? ` (${Math.round((p.peak / dailyLimit) * 100)}% of the cap)`
                                            : ''}
                                    </TableCell>
                                    <TableCell align="right">{formatCostUsd(p.cost)}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </>
            )}
        </SettingsSection>
    );
}
