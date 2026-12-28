import { useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';
import { SspartButton } from '@sspart/ui/button';

const MONO = '"JetBrains Mono", monospace';

export type TrackerWorkflowOption = { id: string; name: string };

/** A dry run of a member's query: how many match, and the first few (`owned_by`: one issue is one Task). */
export interface ITrackerQueryTest {
    count: number;
    /** The tracker stopped counting at `count` (shown as "250+"). */
    capped?: boolean;
    matches: { label: string; owned_by: string | null }[];
}

interface Props {
    testId: string;
    saved: { query: string; workflow_id: string | null } | null;
    placeholder: string;
    helperText: ReactNode;
    /** One-click fills of the query box, e.g. "Assigned to me". */
    presets?: { label: string; query: string }[];
    /** The source's workflow name, shown as the empty choice. */
    teamWorkflow: string | null;
    options: TrackerWorkflowOption[];
    onSave: (query: string, workflowId: string | null) => Promise<unknown>;
    onRemove: () => Promise<unknown>;
    onTest: (query: string) => Promise<ITrackerQueryTest>;
    /** Under the buttons, e.g. the query's last sync message. */
    footer?: ReactNode;
    /** Replaces the query box with form controls that write the query text (e.g. Asana's filter JSON), for trackers with no query language. */
    editor?: (query: string, setQuery: (q: string) => void) => ReactNode;
}

/**
 * A member's own query on a personal tracker source (Jira, Azure DevOps, …): ANDed with the
 * source's scope, run on their own connection, imports Tasks they own on the workflow they pick.
 * Key it by the saved value so a save or remove resets the fields.
 */
export function MyTrackerQueryForm({ testId, saved, placeholder, helperText, presets, teamWorkflow, options, onSave, onRemove, onTest, footer, editor }: Props) {
    const toast = useToast();
    const [query, setQuery] = useState(saved?.query ?? '');
    const [workflowId, setWorkflowId] = useState(saved?.workflow_id ?? '');
    const [busy, setBusy] = useState<'save' | 'remove' | 'test' | null>(null);
    const [tested, setTested] = useState<ITrackerQueryTest | null>(null);
    const trimmed = query.trim();
    const unchanged = trimmed === saved?.query && workflowId === (saved.workflow_id ?? '');

    async function run<T>(what: 'save' | 'remove' | 'test', fn: () => Promise<T>, done?: (r: T) => void) {
        setBusy(what);
        try {
            done?.(await fn());
        } catch (e) {
            toast.show({ message: e instanceof Error ? e.message : 'Something went wrong' });
        } finally {
            setBusy(null);
        }
    }

    return (
        <Box data-testid={testId} sx={{ mt: 1, p: 1, borderRadius: '8px', background: COLOR.neutral.bg }}>
            <Typography sx={{ fontSize: 12, fontWeight: 600, color: COLOR.text.primary, mb: 0.5 }}>My query</Typography>
            {editor?.(query, setQuery)}
            {!editor && (
                <TextField
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    size="small"
                    fullWidth
                    multiline
                    placeholder={placeholder}
                    slotProps={{
                        htmlInput: {
                            'aria-label': 'My query',
                            style: { fontFamily: MONO, fontSize: 13 },
                        },
                    }}
                    helperText={helperText}
                />
            )}
            {presets?.map((p) => (
                <Box
                    key={p.label}
                    sx={{
                        mt: 0.25
                    }}>
                    <SspartButton tone='neutral' variant='ghost' size="small" onClick={() => setQuery(p.query)}>
                        {p.label}
                    </SspartButton>
                </Box>
            ))}
            <TextField
                select
                label="My workflow"
                value={workflowId}
                onChange={(e) => setWorkflowId(e.target.value)}
                size="small"
                fullWidth
                sx={{ mt: 0.75 }}
                // Shows "Team workflow (…)" for the empty value instead of a blank box.
                slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
                helperText="The workflow that works what your query finds."
            >
                <MenuItem value="">Team workflow ({teamWorkflow ?? 'none: Tasks stay drafts'})</MenuItem>
                {options.map((w) => (
                    <MenuItem key={w.id} value={w.id}>
                        {w.name}
                    </MenuItem>
                ))}
            </TextField>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 0.75, flexWrap: 'wrap' }}>
                <SspartButton
                    size="small"
                    disabled={!trimmed || unchanged || busy !== null}
                    onClick={() => void run('save', () => onSave(trimmed, workflowId || null), () => toast.show({ message: 'Your query is saved' }))}>
                    Save
                </SspartButton>
                <SspartButton
                    tone='neutral'
                    variant='outline'
                    size="small"
                    disabled={!trimmed || busy !== null}
                    onClick={() => void run('test', () => onTest(trimmed), setTested)}>
                    {busy === 'test' ? 'Testing…' : 'Test'}
                </SspartButton>
                {saved !== null && (
                    <SspartButton
                        tone='error'
                        variant='ghost'
                        size="small"
                        disabled={busy !== null}
                        onClick={() =>
                            void run('remove', onRemove, () => {
                                setQuery('');
                                setWorkflowId('');
                                toast.show({ message: 'Your query is removed' });
                            })
                        }>
                        Remove
                    </SspartButton>
                )}
                {tested && (
                    <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                        <Box component="span" sx={{ fontFamily: MONO }}>
                            {tested.count}
                            {tested.capped ? '+' : ''}
                        </Box>{' '}
                        {tested.count === 1 && !tested.capped ? 'match' : 'matches'}
                        {tested.matches.length > 0
                            ? `: ${tested.matches.map((m) => (m.owned_by ? `${m.label} (owned by ${m.owned_by})` : m.label)).join(', ')}`
                            : ''}
                    </Typography>
                )}
            </Box>
            {footer}
        </Box>
    );
}
