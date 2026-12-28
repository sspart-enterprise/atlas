import Box from '@mui/material/Box';
import { FilterPill, DropdownChip, SearchPillTextField } from './filterPrimitives.js';
import { COLOR } from '../theme/colors.js';
import type { AgentCli, CliSessionStatus, IProject } from '@atlas/shared';
import { CLI_OPTIONS } from '../utils/cliPresentation.js';

export type StatusFilterKey = 'all' | CliSessionStatus;
export type CliFilterKey = 'all' | AgentCli;

const CLI_FILTER_OPTIONS: ReadonlyArray<{ value: CliFilterKey; label: string }> = [
    { value: 'all', label: 'Any' },
    ...CLI_OPTIONS,
];

interface StatusChip {
    key: StatusFilterKey;
    label: string;
    icon: string;
    accent?: { bg: string; fg: string };
}

const STATUS_CHIPS: StatusChip[] = [
    { key: 'all', label: 'All', icon: 'list' },
    {
        key: 'active',
        label: 'Active',
        icon: 'play_arrow',
        accent: { bg: COLOR.success.fill, fg: COLOR.success.onFill },
    },
    {
        key: 'paused',
        label: 'Paused',
        icon: 'pause',
        accent: { bg: COLOR.warning.fill, fg: COLOR.warning.onFill },
    },
    {
        key: 'closed',
        label: 'Closed',
        icon: 'check_circle',
        accent: { bg: COLOR.neutral.bg, fg: COLOR.text.primary },
    },
    {
        key: 'errored',
        label: 'Errored',
        icon: 'error',
        accent: { bg: COLOR.error.fill, fg: COLOR.error.onFill },
    },
];

interface TerminalFiltersProps {
    status: StatusFilterKey;
    cli: CliFilterKey;
    projectId: string | 'all';
    search: string;
    counts: Record<StatusFilterKey, number>;
    projects: IProject[];
    onStatusChange: (next: StatusFilterKey) => void;
    onCliChange: (next: CliFilterKey) => void;
    onProjectChange: (next: string | 'all') => void;
    onSearchChange: (next: string) => void;
}

export function TerminalFilters({
    status,
    cli,
    projectId,
    search,
    counts,
    projects,
    onStatusChange,
    onCliChange,
    onProjectChange,
    onSearchChange,
}: TerminalFiltersProps) {
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
            {/* Status chip row */}
            <Box
                sx={{
                    display: 'flex',
                    gap: 1,
                    flexWrap: { xs: 'nowrap', md: 'wrap' },
                    overflowX: { xs: 'auto', md: 'visible' },
                    pb: { xs: 0.5, md: 0 },
                    mx: { xs: -1.5, md: 0 },
                    px: { xs: 1.5, md: 0 },
                    '&::-webkit-scrollbar': { display: 'none' },
                    msOverflowStyle: 'none',
                    scrollbarWidth: 'none',
                    '& > *': { flexShrink: 0 },
                }}
            >
                {STATUS_CHIPS.map((c) => (
                    <FilterPill
                        key={c.key}
                        label={c.label}
                        count={counts[c.key]}
                        selected={status === c.key}
                        onClick={() => onStatusChange(c.key)}
                        accentColor={c.accent}
                        icon={
                            <Box
                                component="span"
                                className="material-symbols-rounded"
                                aria-hidden="true"
                                sx={{
                                    fontSize: 16,
                                    color:
                                        status === c.key
                                            ? (c.accent?.fg ?? COLOR.brand.onFill)
                                            : (c.accent?.bg ?? COLOR.text.secondary),
                                }}
                            >
                                {c.icon}
                            </Box>
                        }
                    />
                ))}
            </Box>

            {/* Dropdown + search row */}
            <Box
                sx={{
                    display: 'flex',
                    gap: 1,
                    flexWrap: 'wrap',
                    alignItems: 'center',
                }}
            >
                <DropdownChip<CliFilterKey>
                    label="CLI"
                    value={cli}
                    options={[...CLI_FILTER_OPTIONS]}
                    onChange={onCliChange}
                />
                <DropdownChip<string | 'all'>
                    label="Project"
                    value={projectId}
                    options={[
                        { value: 'all', label: 'Any' },
                        ...projects.map((p) => ({ value: p.id, label: p.name })),
                    ]}
                    onChange={onProjectChange}
                />
                <Box sx={{ flex: 1, minWidth: 200, display: 'flex', justifyContent: 'flex-end' }}>
                    <SearchPillTextField
                        label="Search title, branch, id"
                        value={search}
                        onChange={onSearchChange}
                    />
                </Box>
            </Box>
        </Box>
    );
}
