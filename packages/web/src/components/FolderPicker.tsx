import { useEffect, useRef, useState, type CSSProperties } from 'react';
import Box from '@mui/material/Box';
import TextField from '@mui/material/TextField';
import Popover from '@mui/material/Popover';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import CircularProgress from '@mui/material/CircularProgress';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import type { api, FsListResponse } from '../api/api.js';
import { COLOR } from '../theme/colors.js';

import { SspartIcon } from '@sspart/ui/icon';

import { SspartButton, SspartIconButton } from '@sspart/ui/button';

type StatStatus = 'idle' | 'checking' | 'exists' | 'missing' | 'not_a_directory';

interface Props {
    value: string;
    onChange: (path: string) => void;
    /** Accessible name for the path input. Callers render their own visual
     *  label (a `Row label=` sibling, a <Typography> above), which is NOT
     *  associated with the input — without this it has no accessible name. */
    ariaLabel?: string;
    placeholder?: string;
    error?: boolean;
    autoFocus?: boolean;
    fullWidth?: boolean;
    size?: 'small' | 'medium';
    textFieldSx?: object;
    inputStyle?: CSSProperties;
    onEnterCommit?: () => void;
    /** Whose folders to browse — a runner's (`api.runners.fs(id)`, `local.rpc`).
     *  Without one the picker is a plain path field: the server lists no folders. */
    fs?: FsSource | undefined;
}

type FsSource = ReturnType<typeof api.runners.fs>;

const MONO = '"JetBrains Mono", monospace';

export function FolderPicker(props: Props) {
    const {
        value,
        onChange,
        ariaLabel,
        placeholder,
        error = false,
        autoFocus = false,
        fullWidth = true,
        size = 'medium',
        textFieldSx,
        onEnterCommit,
        fs,
    } = props;

    // The Browse button and its popover render only with a source.
    const browse = fs as FsSource;
    const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
    const [listing, setListing] = useState<FsListResponse | null>(null);
    const [listLoading, setListLoading] = useState(false);
    const [listError, setListError] = useState<string | null>(null);
    const [stat, setStat] = useState<StatStatus>('idle');
    const statTimer = useRef<number | null>(null);
    const buttonRef = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        if (statTimer.current !== null) window.clearTimeout(statTimer.current);
        const trimmed = value.trim();
        if (trimmed === '' || !fs) {
            setStat('idle');
            return;
        }
        setStat('checking');
        statTimer.current = window.setTimeout(() => {
            void fs
                .stat(trimmed)
                .then((r) => {
                    if (!r.exists) setStat('missing');
                    else if (!r.is_directory) setStat('not_a_directory');
                    else setStat('exists');
                })
                .catch(() => setStat('missing'));
        }, 300);
        return () => {
            if (statTimer.current !== null) window.clearTimeout(statTimer.current);
        };
    }, [value, fs]);

    async function loadListing(path: string) {
        setListLoading(true);
        setListError(null);
        try {
            const r = await browse.list(path);
            setListing(r);
        } catch (err) {
            setListError(err instanceof Error ? err.message : 'Could not list folder');
        } finally {
            setListLoading(false);
        }
    }

    async function handleOpen() {
        if (!buttonRef.current) return;
        setAnchorEl(buttonRef.current);
        const trimmed = value.trim();
        if (trimmed === '') {
            try {
                const home = await browse.home();
                await loadListing(home.path);
            } catch {
                await loadListing('');
            }
            return;
        }
        try {
            await loadListing(trimmed);
            /* v8 ignore start -- loadListing() catches internally and never rethrows, so this
             * catch block (and its nested home-fallback) is unreachable given the current
             * implementation; kept defensively in case that invariant ever changes. */
        } catch {
            try {
                const home = await browse.home();
                await loadListing(home.path);
            } catch {
                await loadListing('');
            }
        }
        /* v8 ignore stop */
    }

    function handleClose() {
        setAnchorEl(null);
        setListError(null);
    }

    async function descendInto(name: string) {
        /* v8 ignore next -- defensive guard: only invoked from list rows that exist solely when listing is non-null. */
        if (!listing) return;
        if (listing.path === '') {
            // Drives mode — child names are already absolute paths like "C:\\".
            await loadListing(name);
            return;
        }
        try {
            const r = await browse.join(listing.path, name);
            await loadListing(r.path);
        } catch {
            setListError('Could not enter folder');
        }
    }

    async function goUp() {
        /* v8 ignore next -- defensive guard: the Up button is disabled while listing is null, so a real/jsdom click can never reach this. */
        if (!listing) return;
        if (listing.parent === null) {
            // At a drive root on Windows — pop up to the drives list.
            if (listing.path.match(/^[A-Za-z]:\\?$/)) {
                await loadListing('drives');
            }
            return;
        }
        await loadListing(listing.parent);
    }

    async function goHome() {
        try {
            const r = await browse.home();
            await loadListing(r.path);
        } catch {
            setListError('Could not resolve home');
        }
    }

    function useThisFolder() {
        // The "Use this folder" button is disabled whenever `!listing || listing.path === ''`,
        // so a real/jsdom click can only ever reach here with `listing.path === ''` (drives mode) —
        // the `!listing` half is unreachable through the UI (covered by the drives-mode test below).
        /* v8 ignore next */
        if (!listing || listing.path === '') return;
        onChange(listing.path);
        handleClose();
    }

    const statAdornment = (() => {
        if (stat === 'checking') {
            return (
                <CircularProgress
                    size={14}
                    aria-label="Checking folder"
                    sx={{ color: COLOR.text.secondary }}
                />
            );
        }
        if (stat === 'exists') {
            return (
                <Tooltip title="Folder exists">
                    <Box component="span" sx={{ display: 'inline-flex' }}><SspartIcon
                        name='check'
                        size={18}
                        style={{
                            color: COLOR.success.fg
                        }} /></Box>
                </Tooltip>
            );
        }
        if (stat === 'missing' || stat === 'not_a_directory') {
            return (
                <Tooltip
                    title={stat === 'missing' ? 'Folder not found' : 'Path is not a directory'}
                >
                    <Box component="span" sx={{ display: 'inline-flex' }}><SspartIcon
                        name='alert'
                        size={18}
                        style={{
                            color: COLOR.warning.fg
                        }} /></Box>
                </Tooltip>
            );
        }
        return null;
    })();

    const open = anchorEl !== null;

    return (
        <Box
            sx={{
                display: 'flex',
                flexDirection: { xs: 'column', sm: 'row' },
                alignItems: { xs: 'stretch', sm: 'stretch' },
                gap: 0.75,
                flex: fullWidth ? 1 : undefined,
            }}
        >
            <TextField
                value={value}
                onChange={(e) => onChange(e.target.value)}
                {...(placeholder !== undefined ? { placeholder } : {})}
                error={error}
                autoFocus={autoFocus}
                size={size}
                fullWidth={fullWidth}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' && onEnterCommit) onEnterCommit();
                }}
                {...(textFieldSx ? { sx: textFieldSx } : {})}
                slotProps={{
                    input: {
                        endAdornment: statAdornment ? (
                            <Box sx={{ display: 'flex', alignItems: 'center', mr: 0.25 }}>
                                {statAdornment}
                            </Box>
                        ) : null,
                        sx: { fontFamily: MONO, fontSize: 14 },
                    },
                    // Merged here on purpose: a second `slotProps` prop would
                    // replace this object wholesale rather than merge.
                    ...(ariaLabel !== undefined ? { htmlInput: { 'aria-label': ariaLabel } } : {}),
                }}
            />
            {fs && (
                <SspartButton
                    variant='outline'
                    ref={buttonRef}
                    icon='folder'
                    onClick={() => void handleOpen()}>
                    Browse…
                </SspartButton>
            )}
            {fs && (
                <Popover
                    open={open}
                    anchorEl={anchorEl}
                    onClose={handleClose}
                    anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                    transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                    slotProps={{
                        paper: {
                            sx: {
                                width: 460,
                                maxHeight: 480,
                                display: 'flex',
                                flexDirection: 'column',
                                mt: 0.5,
                                border: `1px solid ${COLOR.border.base}`,
                            },
                        },
                    }}
                >
                    <Box
                        sx={{
                            px: 1,
                            py: 0.75,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 0.5,
                            borderBottom: `1px solid ${COLOR.border.base}`,
                            bgcolor: COLOR.neutral.bg,
                        }}
                    >
                        <Tooltip title="Up">
                            <span>
                                <SspartIconButton
                                    icon='arrow-up'
                                    label="Up one folder"
                                    size="small"
                                    onClick={() => void goUp()}
                                    disabled={
                                        !listing ||
                                        listing.path === '' ||
                                        (listing.parent === null &&
                                            !listing.path.match(/^[A-Za-z]:\\?$/))
                                    } />
                            </span>
                        </Tooltip>
                        <SspartIconButton icon='home' label="Home" size="small" onClick={() => void goHome()} />
                        <Typography
                            sx={{
                                flex: 1,
                                fontFamily: MONO,
                                fontSize: 12,
                                color: COLOR.text.secondary,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                            }}
                            title={listing?.path ?? ''}
                        >
                            {listing?.path === '' ? 'Drives' : (listing?.path ?? '—')}
                        </Typography>
                    </Box>

                    <Box sx={{ flex: 1, overflow: 'auto', minHeight: 200 }}>
                        {listLoading ? (
                            <Box
                                sx={{
                                    display: 'flex',
                                    justifyContent: 'center',
                                    alignItems: 'center',
                                    height: 200,
                                }}
                            >
                                <CircularProgress size={20} aria-label="Loading folders" />
                            </Box>
                        ) : listError ? (
                            <Box
                                sx={{
                                    p: 1.5,
                                    color: COLOR.warning.fg,
                                    fontSize: 13,
                                    display: 'flex',
                                    gap: 0.5,
                                    alignItems: 'center',
                                }}
                            >
                                <SspartIcon name='alert' size={18} />
                                {listError}
                            </Box>
                        ) : listing && listing.entries.length === 0 ? (
                            <Box
                                sx={{
                                    p: 1.5,
                                    color: COLOR.text.secondary,
                                    fontSize: 13,
                                    textAlign: 'center',
                                }}
                            >
                                No subfolders here.
                            </Box>
                        ) : (
                            <List dense disablePadding>
                                {listing?.entries.map((entry) => (
                                    <ListItemButton
                                        key={entry.name}
                                        onClick={() => void descendInto(entry.name)}
                                        sx={{
                                            py: 0.375,
                                            '&:hover': { bgcolor: COLOR.neutral.bg },
                                        }}
                                    >
                                        <ListItemIcon sx={{ minWidth: 32 }}>
                                            {listing.path === '' ? (
                                                <SspartIcon
                                                    name='database'
                                                    size={18}
                                                    style={{
                                                        color: COLOR.text.secondary
                                                    }} />
                                            ) : (
                                                <SspartIcon
                                                    name='folder'
                                                    size={18}
                                                    style={{
                                                        color: COLOR.brand.fg
                                                    }} />
                                            )}
                                        </ListItemIcon>
                                        <ListItemText
                                            primary={entry.name}
                                            slotProps={{
                                                primary: {
                                                    sx: {
                                                        fontFamily: MONO,
                                                        fontSize: 13,
                                                        color: COLOR.text.primary,
                                                    },
                                                },
                                            }}
                                        />
                                    </ListItemButton>
                                ))}
                            </List>
                        )}
                    </Box>

                    <Box
                        sx={{
                            px: 1,
                            py: 0.75,
                            display: 'flex',
                            justifyContent: 'flex-end',
                            gap: 0.5,
                            borderTop: `1px solid ${COLOR.border.base}`,
                            bgcolor: COLOR.neutral.bg,
                        }}
                    >
                        <SspartButton tone='neutral' variant='ghost' size="small" onClick={handleClose}>
                            Cancel
                        </SspartButton>
                        <SspartButton
                            size="small"
                            disabled={!listing || listing.path === ''}
                            onClick={useThisFolder}>
                            Use this folder
                        </SspartButton>
                    </Box>
                </Popover>
            )}
        </Box>
    );
}
