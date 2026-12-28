import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { COLOR } from '../theme/colors.js';
import { SspartDialog } from '@sspart/ui/overlays';

interface IShortcutsDialogProps {
    open: boolean;
    onClose: () => void;
}

interface IShortcutRow {
    keys: string[];
    desc: string;
    sequence?: boolean;
}

interface IShortcutSection {
    title: string;
    rows: IShortcutRow[];
}

const SECTIONS: IShortcutSection[] = [
    {
        title: 'Go to (press G then key)',
        rows: [
            { keys: ['G', 'D'], desc: 'Dashboard', sequence: true },
            { keys: ['G', 'P'], desc: 'Projects', sequence: true },
            { keys: ['G', 'T'], desc: 'Tasks', sequence: true },
            { keys: ['G', 'Q'], desc: 'Queue', sequence: true },
            { keys: ['G', 'A'], desc: 'Agents', sequence: true },
            { keys: ['G', 'N'], desc: 'Notifications', sequence: true },
            { keys: ['G', 'S'], desc: 'Preferences', sequence: true },
        ],
    },
    {
        title: 'Dialog',
        rows: [
            { keys: ['Ctrl', 'K'], desc: 'Open Keyboard Shortcuts' },
            { keys: ['?'], desc: 'Open Keyboard Shortcuts' },
            { keys: ['Esc'], desc: 'Close any open dialog or popover' },
        ],
    },
];

const MONO_FONT = '"JetBrains Mono", monospace';

function Kbd({ children }: { children: React.ReactNode }) {
    return (
        <Box
            component="kbd"
            sx={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                bgcolor: COLOR.neutral.bg,
                color: COLOR.text.primary,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '4px',
                padding: '2px 6px',
                fontFamily: MONO_FONT,
                fontSize: '0.6875rem',
                lineHeight: 1,
                minWidth: 18,
            }}
        >
            {children}
        </Box>
    );
}

export function ShortcutsDialog({ open, onClose }: IShortcutsDialogProps) {
    return (
        <SspartDialog
            open={open}
            onClose={onClose}
            title="Keyboard shortcuts"
            description="Press ? from anywhere to open this dialog."
        >

            {SECTIONS.map((section) => (
                <Box key={section.title} sx={{ mt: 2 }}>
                    <Typography
                        sx={{
                            fontSize: '0.6875rem',
                            fontWeight: 600,
                            color: COLOR.text.secondary,
                            mb: 1
                        }}
                    >
                        {section.title}
                    </Typography>
                    <Box
                        sx={{
                            display: 'grid',
                            gridTemplateColumns: 'auto 1fr',
                            columnGap: 2,
                            rowGap: 1,
                            alignItems: 'center',
                        }}
                    >
                        {section.rows.map((row, i) => (
                            <RowFragment key={`${row.keys.join('+')}-${i}`} row={row} />
                        ))}
                    </Box>
                </Box>
            ))}
        </SspartDialog>
    );
}

function RowFragment({ row }: { row: IShortcutRow }) {
    return (
        <>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                {row.keys.map((k, i) => (
                    <Box
                        key={`${k}-${i}`}
                        component="span"
                        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25 }}
                    >
                        {i > 0 && (
                            <Typography
                                component="span"
                                sx={{
                                    fontSize: 11,
                                    color: COLOR.text.secondary,
                                    mx: 0.125,
                                }}
                            >
                                {row.sequence ? 'then' : '+'}
                            </Typography>
                        )}
                        <Kbd>{k}</Kbd>
                    </Box>
                ))}
            </Box>
            <Typography sx={{ fontSize: 14, color: COLOR.text.primary }}>{row.desc}</Typography>
        </>
    );
}
