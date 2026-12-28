import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import InputAdornment from '@mui/material/InputAdornment';
import { COLOR } from '../theme/colors.js';

// ── Pill-style primary filter ─────────────────────────────────────────────

interface FilterPillProps {
    label: string;
    count?: number | undefined;
    selected: boolean;
    onClick: () => void;
    icon?: ReactNode | undefined;
    accentColor?: { bg: string; fg: string } | undefined;
}

export function FilterPill({
    label,
    count,
    selected,
    onClick,
    icon,
    accentColor,
}: FilterPillProps) {
    const selectedBg = accentColor?.bg ?? COLOR.text.primary;
    // onAccent is white in light mode and dark-slate in dark mode so the
    // selected pill text stays legible against the (theme-flipping) accent bg.
    const selectedFg = accentColor?.fg ?? COLOR.brand.onFill;
    return (
        <Box
            role="button"
            tabIndex={0}
            onClick={onClick}
            onKeyDown={(e: KeyboardEvent) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onClick();
                }
            }}
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: icon ? 0.375 : 0.75,
                padding: '4px 12px',
                borderRadius: '9999px',
                cursor: 'pointer',
                userSelect: 'none',
                transition: 'all 150ms ease',
                fontSize: 13,
                fontWeight: 500,
                bgcolor: selected ? selectedBg : COLOR.bg.elevated,
                color: selected ? selectedFg : COLOR.text.primary,
                border: selected ? '1px solid transparent' : `1px solid ${COLOR.border.base}`,
                '&:hover': {
                    bgcolor: selected ? selectedBg : COLOR.neutral.bg,
                },
            }}
        >
            {icon}
            <Box component="span">{label}</Box>
            {count !== undefined && (
                <Box
                    component="span"
                    sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minWidth: 20,
                        padding: '0 6px',
                        borderRadius: '9999px',
                        fontFamily: '"JetBrains Mono", monospace',
                        fontSize: 11,
                        fontWeight: 600,
                        bgcolor: selected
                            ? `color-mix(in srgb, ${COLOR.brand.onFill} 18%, transparent)`
                            : COLOR.neutral.bg,
                        color: selected ? selectedFg : COLOR.text.secondary,
                    }}
                >
                    {count}
                </Box>
            )}
        </Box>
    );
}

// ── Dropdown chip ─────────────────────────────────────────────────────────

interface DropdownOption<T extends string | null = string | null> {
    value: T;
    label: string;
}

interface DropdownChipProps<T extends string | null> {
    label: string;
    value: T;
    options: DropdownOption<T>[];
    onChange: (v: T) => void;
}

export function DropdownChip<T extends string | null>({
    label,
    value,
    options,
    onChange,
}: DropdownChipProps<T>) {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const current = options.find((o) => o.value === value) ?? options[0];
    return (
        <>
            <Box
                role="button"
                tabIndex={0}
                onClick={(e) => setAnchor(e.currentTarget)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') setAnchor(e.currentTarget as HTMLElement);
                }}
                sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 0.5,
                    padding: '4px 10px 4px 12px',
                    borderRadius: '9999px',
                    cursor: 'pointer',
                    userSelect: 'none',
                    transition: 'all 150ms ease',
                    fontSize: 13,
                    fontWeight: 500,
                    bgcolor: COLOR.bg.elevated,
                    color: COLOR.text.primary,
                    border: `1px solid ${COLOR.border.base}`,
                    '&:hover': { bgcolor: COLOR.neutral.bg },
                }}
            >
                <Typography component="span" sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                    {label}:
                </Typography>
                <Typography
                    component="span"
                    sx={{ fontSize: 13, color: COLOR.text.primary, fontWeight: 500 }}
                >
                    {current?.label ?? 'any'}
                </Typography>
                <Box
                    component="span"
                    className="material-symbols-rounded"
                    aria-hidden="true"
                    sx={{ fontSize: 16, color: COLOR.text.secondary }}
                >
                    arrow_drop_down
                </Box>
            </Box>
            <Menu
                anchorEl={anchor}
                open={Boolean(anchor)}
                onClose={() => setAnchor(null)}
                slotProps={{
                    paper: {
                        sx: {
                            borderRadius: '10px',
                            border: `1px solid ${COLOR.border.base}`,
                            minWidth: 180,
                        },
                    },
                }}
            >
                {options.map((o) => (
                    <MenuItem
                        key={String(o.value)}
                        onClick={() => {
                            onChange(o.value);
                            setAnchor(null);
                        }}
                        sx={{ fontSize: 13, py: 0.625 }}
                    >
                        {o.label}
                        {o.value === value && (
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{ fontSize: 16, color: COLOR.brand.fg, ml: 'auto' }}
                            >
                                check
                            </Box>
                        )}
                    </MenuItem>
                ))}
            </Menu>
        </>
    );
}

// ── Search box with `/` keyboard shortcut ────────────────────────────────
//
// Uses the unified outlined+label TextField shell from the theme (40px tall,
// no pill rounding). The `/` keyboard shortcut still focuses the field, and
// a `/` hint chip sits in the end adornment as a discoverability cue.

interface SearchPillTextFieldProps {
    /** Floating label shown in the notched outline. */
    label?: string;
    value: string;
    onChange: (next: string) => void;
    minWidth?: number | undefined;
}

export function SearchPillTextField({
    label,
    value,
    onChange,
    minWidth = 240,
}: SearchPillTextFieldProps) {
    const inputRef = useRef<HTMLInputElement | null>(null);
    useEffect(() => {
        function onKey(e: globalThis.KeyboardEvent) {
            if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                const target = e.target as HTMLElement;
                if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;
                e.preventDefault();
                inputRef.current?.focus();
            }
        }
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    return (
        <TextField
            label={label ?? 'Search'}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            inputRef={inputRef}
            sx={{
                width: { xs: '100%', md: 'auto' },
                minWidth: { xs: 0, md: minWidth },
            }}
            slotProps={{
                input: {
                    startAdornment: (
                        <InputAdornment position="start">
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{ fontSize: 18, color: COLOR.text.secondary }}
                            >
                                search
                            </Box>
                        </InputAdornment>
                    ),
                    endAdornment: (
                        <InputAdornment position="end">
                            <Box
                                component="span"
                                sx={{
                                    fontFamily: '"JetBrains Mono", monospace',
                                    fontSize: 11,
                                    color: COLOR.text.secondary,
                                    border: `1px solid ${COLOR.border.base}`,
                                    borderRadius: '4px',
                                    px: 0.375,
                                    py: 0.125,
                                    lineHeight: 1.2,
                                    display: { xs: 'none', md: 'inline-flex' },
                                }}
                            >
                                /
                            </Box>
                        </InputAdornment>
                    ),
                },
            }}
        />
    );
}

// ── Sortable table header cell ────────────────────────────────────────────

export type SortDir = 'asc' | 'desc';

interface SortableHeaderProps<K extends string> {
    label: string;
    sortKey: K | null;
    current: K | null;
    dir: SortDir;
    onChange: (k: K) => void;
    align?: 'left' | 'right' | undefined;
}

export function SortableHeader<K extends string>({
    label,
    sortKey,
    current,
    dir,
    onChange,
    align,
}: SortableHeaderProps<K>) {
    const active = current === sortKey;
    // A button, so the sort is reachable by keyboard; its name says the order.
    return (
        <ButtonBase
            disabled={!sortKey}
            onClick={() => sortKey && onChange(sortKey)}
            aria-label={
                active
                    ? `${label}, sorted ${dir === 'asc' ? 'ascending' : 'descending'}`
                    : `Sort by ${label}`
            }
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.25,
                cursor: sortKey ? 'pointer' : 'default',
                userSelect: 'none',
                justifyContent: align === 'right' ? 'flex-end' : 'flex-start',
                '&.Mui-focusVisible': { outline: `2px solid ${COLOR.brand.mark}` },
            }}
        >
            <Typography
                sx={{
                    fontSize: 11,
                    fontWeight: 600,
                    color: COLOR.text.secondary
                }}
            >
                {label}
            </Typography>
            {sortKey && (
                <Box
                    component="span"
                    className="material-symbols-rounded"
                    aria-hidden="true"
                    sx={{
                        fontSize: 14,
                        color: active ? COLOR.text.secondary : COLOR.text.tertiary,
                    }}
                >
                    {active && dir === 'asc' ? 'arrow_drop_up' : 'arrow_drop_down'}
                </Box>
            )}
        </ButtonBase>
    );
}
