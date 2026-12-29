// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useMemo } from 'react';
import { SspartChart, type SspartChartProps } from '@sspart/ui/chart';
import { useTokens } from '@sspart/ui/theme';
import { seriesColors } from '../../theme/tokens.js';

/** The series colours as plain values: a chart is drawn on canvas, which can't read CSS variables. */
export function useSeriesColors() {
    const { chart } = useTokens();
    return useMemo(() => seriesColors(chart), [chart]);
}

type SeriesColor = keyof ReturnType<typeof seriesColors>;

// Two buckets in a wide card would otherwise be two slabs.
const THIN_BARS: NonNullable<SspartChartProps['options']> = { datasets: { bar: { maxBarThickness: 22 } } };

/** A count has no half: the axis leaves those ticks blank. */
export const wholeTick = (v: number) => (Number.isInteger(v) ? v.toLocaleString() : '');

/** One bar per bucket; several series stack. */
export function BucketBars<R extends { label: string }>({
    label,
    rows,
    series,
    format,
    height = 240,
}: {
    label: string;
    rows: R[];
    series: Array<{ key: keyof R; name: string; color: SeriesColor }>;
    format: (v: number) => string;
    height?: number;
}) {
    const colors = useSeriesColors();
    return (
        <SspartChart
            kind={series.length > 1 ? 'stacked-bar' : 'bar'}
            label={label}
            labels={rows.map((r) => r.label)}
            series={series.map((s) => ({ label: s.name, data: rows.map((r) => Number(r[s.key])), color: colors[s.color] }))}
            format={format}
            height={height}
            options={THIN_BARS}
        />
    );
}
