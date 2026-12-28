// What Atlas adds to the @sspart tokens: status and chart roles, label colours, and the code surfaces.
import { COLOR } from './colors.js';

/** Terminal and diff surfaces, which the shared palette has no role for (values in theme-vars.css). */
export const CODE_COLOR = {
    terminalBg: 'var(--atlas-terminalBg)',
    terminalFgOk: 'var(--atlas-terminalFgOk)',
    terminalFgErr: 'var(--atlas-terminalFgErr)',
    diffAddBg: 'var(--atlas-diffAddBg)',
    diffDelBg: 'var(--atlas-diffDelBg)',
    diffAddWord: 'var(--atlas-diffAddWord)',
    diffDelWord: 'var(--atlas-diffDelWord)',
    diffGutterBg: 'var(--atlas-diffGutterBg)',
    diffGutterFg: 'var(--atlas-diffGutterFg)',
    diffFillerBg: 'var(--atlas-diffFillerBg)',
    diffHunkBg: 'var(--atlas-diffHunkBg)',
    diffHunkFg: 'var(--atlas-diffHunkFg)',
    diffTokKeyword: 'var(--atlas-diffTokKeyword)',
    diffTokString: 'var(--atlas-diffTokString)',
    diffTokComment: 'var(--atlas-diffTokComment)',
    diffTokNumber: 'var(--atlas-diffTokNumber)',
    diffTokPunct: 'var(--atlas-diffTokPunct)',
} as const;

export const MOTION = {
    micro: 100,
    hover: 150,
    dropdown: 180,
    modal: 250,
    page: 400,
} as const;

export const MOTION_EASING = {
    standard: 'cubic-bezier(0.4, 0, 0.2, 1)',
    decelerate: 'cubic-bezier(0, 0, 0.2, 1)',
    accelerate: 'cubic-bezier(0.4, 0, 1, 1)',
} as const;

export const TOUCH = {
    rowMin: 56,
    iconButton: 40,
    cta: 44,
} as const;

export const MOBILE_SHELL = {
    appBarHeight: 56,
    bottomNavHeight: 56,
    fabBottomOffset: 80,
} as const;

/** Off screen but still read by screen readers (the usual "sr-only" box). */
export const VISUALLY_HIDDEN = {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    padding: 0,
    border: 0,
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
} as const;

export interface StatusPaletteEntry {
    label: string;
    /** Chip fill. */
    bg: string;
    /** Text on `bg`. */
    fg: string;
    /** Small standalone dots. */
    dot: string;
}

type Tone = Omit<StatusPaletteEntry, 'label'>;
const tone = (t: 'brand' | 'neutral' | 'success' | 'warning' | 'info' | 'error'): Tone => ({
    bg: COLOR[t].bg,
    fg: COLOR[t].text,
    dot: COLOR[t].mark,
});
export const STATUS_TONE = {
    idle: tone('neutral'),
    ready: tone('info'),
    active: tone('brand'),
    waiting: tone('warning'),
    review: { bg: COLOR.accent.purpleBg, fg: COLOR.accent.purpleText, dot: COLOR.accent.purpleText },
    done: tone('success'),
    failed: tone('error'),
} satisfies Record<string, Tone>;

export const STATUS_PALETTE: Record<string, StatusPaletteEntry> = {
    draft: { label: 'Draft', ...STATUS_TONE.idle },
    ready: { label: 'Ready', ...STATUS_TONE.ready },
    in_progress: { label: 'In Progress', ...STATUS_TONE.active },
    waiting_for_info: { label: 'Waiting for Info', ...STATUS_TONE.waiting },
    in_review: { label: 'In Review', ...STATUS_TONE.review },
    done: { label: 'Done', ...STATUS_TONE.done },
};

export const DEFAULT_STATUS_PALETTE_ENTRY: StatusPaletteEntry = { label: '', ...STATUS_TONE.idle };

// =====================================================================
// LABEL_COLORS — 10-colour palette for user-assigned labels.
// Consolidated source (was duplicated in LabelsRailRow + LabelsFormField).
// Mercury allows colour for user content; each colour has light + dark pair.
// =====================================================================

export interface LabelColorPair {
    bg: string;
    fg: string;
    border: string;
}

export const LABEL_COLORS = {
    slate: {
        light: { bg: '#F1F5F9', fg: '#0F172A', border: '#CBD5E1' },
        dark: { bg: '#1F2937', fg: '#E2E8F0', border: '#475569' },
    },
    sky: {
        light: { bg: '#E0F2FE', fg: '#0C4A6E', border: '#7DD3FC' },
        dark: { bg: '#0C2A3F', fg: '#BAE6FD', border: '#0369A1' },
    },
    indigo: {
        light: { bg: '#E0E7FF', fg: '#312E81', border: '#A5B4FC' },
        dark: { bg: '#1E1B4B', fg: '#C7D2FE', border: '#4338CA' },
    },
    violet: {
        light: { bg: '#EDE9FE', fg: '#4C1D95', border: '#C4B5FD' },
        dark: { bg: '#2E1065', fg: '#DDD6FE', border: '#6D28D9' },
    },
    pink: {
        light: { bg: '#FCE7F3', fg: '#831843', border: '#F9A8D4' },
        dark: { bg: '#500724', fg: '#FBCFE8', border: '#9D174D' },
    },
    rose: {
        light: { bg: '#FFE4E6', fg: '#881337', border: '#FDA4AF' },
        dark: { bg: '#4C0519', fg: '#FECDD3', border: '#9F1239' },
    },
    amber: {
        light: { bg: '#FEF3C7', fg: '#78350F', border: '#FCD34D' },
        dark: { bg: '#451A03', fg: '#FDE68A', border: '#92400E' },
    },
    yellow: {
        light: { bg: '#FEF9C3', fg: '#713F12', border: '#FDE047' },
        dark: { bg: '#422006', fg: '#FEF08A', border: '#854D0E' },
    },
    emerald: {
        light: { bg: '#D1FAE5', fg: '#064E3B', border: '#6EE7B7' },
        dark: { bg: '#022C22', fg: '#A7F3D0', border: '#047857' },
    },
    teal: {
        light: { bg: '#CCFBF1', fg: '#134E4A', border: '#5EEAD4' },
        dark: { bg: '#042F2E', fg: '#99F6E4', border: '#0F766E' },
    },
} as const;

export type LabelColorKey = keyof typeof LABEL_COLORS;

/** Chart series by what they stand for, so a colour means one thing on every chart. */
export const seriesColors = ([cost = '', output = '', terminal = '', task = '', input = '', , cached = '', jira = '']: readonly string[]) => ({
    cost,
    output,
    terminal,
    task,
    input,
    cached,
    jira,
    subTask: cached,
    runs: cached,
});
const series = seriesColors(COLOR.chart);
const soft = (c: string) => `color-mix(in srgb, ${c} 18%, transparent)`;
export const CHART_PALETTE = {
    ...series,
    costSoft: soft(series.cost),
    terminalSoft: soft(series.terminal),
    grid: COLOR.border.base,
    rail: COLOR.border.control,
} as const;
