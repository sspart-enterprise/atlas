import { useRef, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import Box from '@mui/material/Box';
import FileUploadRounded from '@mui/icons-material/FileUploadRounded';
import { useQueryClient } from '@tanstack/react-query';
import type { IAgent } from '@atlas/shared';
import { api } from '../../api/api.js';
import { COLOR } from '../../theme/colors.js';
import { keyActivate } from '../../utils/keyActivate.js';

interface Props {
    open: boolean;
    onClose: () => void;
    onImported: (agent: IAgent) => void;
}

export function ImportAgentZipModal({ open, onClose, onImported }: Props) {
    const fileRef = useRef<HTMLInputElement>(null);
    const queryClient = useQueryClient();
    const [file, setFile] = useState<File | null>(null);
    const [agentId, setAgentId] = useState('');
    const [uploading, setUploading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** When the manifest's id (or the override) is already taken locally,
     *  the server returns 409 with a suggested alternate; the input flips
     *  into "rename" mode and the user picks a new slug. */
    const [slugTaken, setSlugTaken] = useState<{
        conflictingId: string;
        suggestedId: string;
    } | null>(null);

    const reset = () => {
        setFile(null);
        setAgentId('');
        setError(null);
        setUploading(false);
        setSlugTaken(null);
        if (fileRef.current) fileRef.current.value = '';
    };

    const handleClose = () => {
        if (uploading) return;
        reset();
        onClose();
    };

    const handleSubmit = async () => {
        // Defensive guard only — the Import button's disabled={!file || uploading}
        // means handleSubmit can never fire while file is null.
        /* v8 ignore next */
        if (!file) return;
        setUploading(true);
        setError(null);
        try {
            const opts: { agent_id?: string } = {};
            if (agentId.trim()) opts.agent_id = agentId.trim();
            const agent = await api.agents.importZip(file, opts);
            await queryClient.invalidateQueries({ queryKey: ['agents'] });
            await queryClient.invalidateQueries({ queryKey: ['marketplace'] });
            onImported(agent);
            reset();
        } catch (err) {
            const details = (
                err as { details?: { conflicting_id?: string; suggested_id?: string } }
            )?.details;
            if (details?.conflicting_id && details?.suggested_id) {
                setSlugTaken({
                    conflictingId: details.conflicting_id,
                    suggestedId: details.suggested_id,
                });
                setAgentId(details.suggested_id);
            } else {
                setError(err instanceof Error ? err.message : 'Import failed');
            }
        } finally {
            setUploading(false);
        }
    };

    return (
        <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontWeight: 600 }}>Import agent from zip</DialogTitle>
            <DialogContent>
                <Typography sx={{ fontSize: 13.5, color: COLOR.text.secondary, mb: 1.5 }}>
                    Upload an agent bundle (manifest.json + prompt.md + memory.md +
                    checklists.json). The imported agent is fully owned locally — no link to the
                    marketplace, no upgrade tracking.
                </Typography>
                <Box
                    onClick={() => fileRef.current?.click()}
                    {...keyActivate(() => fileRef.current?.click())}
                    sx={{
                        border: `2px dashed ${COLOR.border.base}`,
                        borderRadius: 2,
                        p: 2,
                        textAlign: 'center',
                        cursor: 'pointer',
                        mb: 1.5,
                        '&:hover': { borderColor: COLOR.border.strong },
                    }}
                >
                    <FileUploadRounded sx={{ fontSize: 36, color: COLOR.text.secondary, mb: 0.5 }} />
                    <Typography sx={{ fontSize: 13, color: COLOR.text.secondary }}>
                        {file ? file.name : 'Click to choose a .zip file'}
                    </Typography>
                </Box>
                <input
                    ref={fileRef}
                    type="file"
                    accept=".zip,application/zip"
                    style={{ display: 'none' }}
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
                {slugTaken ? (
                    <Box
                        sx={{
                            p: 1.25,
                            borderRadius: 1.5,
                            bgcolor: COLOR.warning.bg,
                            border: `1px solid ${COLOR.warning.text}`,
                            mb: 1,
                        }}
                    >
                        <Typography
                            sx={{
                                fontSize: 13,
                                color: COLOR.warning.text,
                                fontWeight: 500,
                                mb: 1,
                            }}
                        >
                            <code>{slugTaken.conflictingId}</code> is already in use locally. Pick a
                            different slug — your existing agent stays untouched.
                        </Typography>
                        <TextField
                            fullWidth
                            size="small"
                            label="New slug"
                            value={agentId}
                            onChange={(e) => setAgentId(e.target.value)}
                            autoFocus
                        />
                    </Box>
                ) : (
                    <TextField
                        fullWidth
                        size="small"
                        label="Override slug (optional)"
                        placeholder="leave blank to use manifest.id"
                        value={agentId}
                        onChange={(e) => setAgentId(e.target.value)}
                        sx={{ mb: 1 }}
                    />
                )}
                {error && (
                    <Typography sx={{ fontSize: 12, color: COLOR.error.fg, mt: 1 }}>
                        {error}
                    </Typography>
                )}
            </DialogContent>
            <DialogActions sx={{ px: 1.5, pb: 1.25 }}>
                <Button onClick={handleClose} sx={{ textTransform: 'none' }} disabled={uploading}>
                    Cancel
                </Button>
                <Button
                    variant="contained"
                    onClick={handleSubmit}
                    disabled={!file || uploading}
                    sx={{
                        textTransform: 'none',
                        fontWeight: 600,
                        bgcolor: COLOR.brand.fill,
                        boxShadow: 'none',
                        '&:hover': { bgcolor: COLOR.brand.fillHover, boxShadow: 'none' },
                    }}
                >
                    {uploading ? 'Importing…' : slugTaken ? 'Import at new slug' : 'Import'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}
