// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { Sparkline } from '../pages/analytics/_chrome.js';
import { SspartText } from '@sspart/ui/layout';

interface TrendSparklineProps {
    /** Oldest first. A null is a week with nothing measurable, drawn as a gap. */
    values: Array<number | null>;
    /** Read out in full to a screen reader, since the line itself says nothing. */
    label: string;
    width?: number;
    height?: number;
}

// One point is not a trend. Below two weeks the component says so in words
// instead of drawing a dot that reads as a flat line.
export function TrendSparkline({
    values,
    label,
    width = 96,
    height = 24,
}: TrendSparklineProps) {
    const summary = `${label}: ${values.map((v) => (v === null ? 'none' : String(v))).join(', ')}`;
    if (values.length < 2) {
        return (
            <SspartText variant='caption2' tone='secondary' as='p' title={summary}>
                {values.length === 0 ? 'no weeks yet' : 'one week so far'}
            </SspartText>
        );
    }
    return (
        <Sparkline series={values} label={summary} width={width} height={height} />
    );
}
