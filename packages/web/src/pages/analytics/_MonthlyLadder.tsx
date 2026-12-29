// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartChart } from '@sspart/ui/chart';
import { formatCostUsd } from '../../utils/formatCost.js';
import { ChartEmpty, ChartTitle } from './_chrome.js';
import { useSeriesColors } from './_charts.js';
import { SspartCard } from '@sspart/ui/layout';

interface MomRow {
    month: string;
    key: string;
    cost: number;
    terminalCost: number;
    runs: number;
    terminalSessions: number;
    input: number;
    output: number;
    cached: number;
}

export function MonthlyLadder({ momData }: { momData: MomRow[] }) {
    const colors = useSeriesColors();
    // The month still running is solid; the finished ones step back.
    const faded = (hex: string) => momData.map((_, i) => (i === momData.length - 1 ? hex : `${hex}80`));
    const hasData = momData.some((m) => m.cost > 0 || m.terminalCost > 0 || m.runs > 0);
    if (!hasData) {
        return (
            <SspartCard>
                <ChartTitle
                    title="Trailing 12 months"
                    sub="Agent-run plus terminal-session spend per calendar month."
                />
                <ChartEmpty
                    label="No spend in the trailing 12 months"
                    sub="Once agent runs complete or terminal sessions close, the monthly ladder fills in here."
                />
            </SspartCard>
        );
    }
    return (
        <SspartCard>
            <ChartTitle
                title="Trailing 12 months"
                sub="Agent-run cost stacked under terminal-session cost per calendar month, whatever window is picked above. The current month is solid; earlier months are faded."
            />
            <SspartChart
                kind="stacked-bar"
                label="Spend per calendar month"
                labels={momData.map((m) => m.month)}
                series={[
                    { label: 'Agentic cost', data: momData.map((m) => m.cost), color: colors.cost, colors: faded(colors.cost) },
                    { label: 'Terminal cost', data: momData.map((m) => m.terminalCost), color: colors.terminal, colors: faded(colors.terminal) },
                ]}
                format={formatCostUsd}
                height={300}
            />
        </SspartCard>
    );
}

export default MonthlyLadder;
