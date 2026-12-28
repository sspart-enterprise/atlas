import { useEffect, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Box from '@mui/material/Box';
import type { IMarketplaceAgentSummary } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { CliUnavailableAlert } from '../../components/CliUnavailableAlert.js';
import { useMarketplaceAgentFull } from '../../hooks/useMarketplace.js';

interface Props {
    open: boolean;
    onClose: () => void;
    agent: IMarketplaceAgentSummary;
    installing: boolean;
    onConfirm: (slug: string) => void;
    /** Set by the parent after a 409 SLUG_TAKEN — pre-fills the rename input
     *  with the server's suggested alternate slug. When null, the modal is in
     *  "default slug" state (no rename needed yet). */
    slugTaken?: { conflictingId: string; suggestedId: string } | null;
}

export function AddFromMarketplaceModal({
    open,
    onClose,
    agent,
    installing,
    onConfirm,
    slugTaken,
}: Props) {
    const [slug, setSlug] = useState(agent.id);

    // Reset slug to default whenever the modal opens fresh, or pre-fill the
    // suggested slug when the parent flips into the slug-taken state.
    useEffect(() => {
        if (!open) return;
        setSlug(slugTaken?.suggestedId ?? agent.id);
    }, [open, agent.id, slugTaken?.suggestedId]);

    const isRename = slugTaken != null;
    const trimmed = slug.trim();
    const busy = installing;
    const canSubmit = trimmed.length > 0 && !busy;

    return (
        <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
            <DialogTitle sx={{ fontWeight: 600 }}>Add {agent.name} to your agents</DialogTitle>
            <DialogContent>
                <Typography sx={{ fontSize: 13.5, color: COLOR.text.secondary, mb: 1.5 }}>
                    A fresh copy of the catalog entry will be created in your local agents. You can
                    edit prompts, settings, and checklists after install — your changes never go
                    back to the marketplace.
                </Typography>
                <InstallHints agentId={agent.id} />
                {isRename ? (
                    <Box
                        sx={{
                            p: 1.25,
                            borderRadius: 1.5,
                            bgcolor: COLOR.warning.bg,
                            border: `1px solid ${COLOR.warning.text}`,
                            mb: 1.5,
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
                            <code>{slugTaken!.conflictingId}</code> is already in use locally
                            (likely a previously-installed or detached copy). Pick a different slug
                            for this fresh copy — the existing local agent stays untouched.
                        </Typography>
                        <TextField
                            fullWidth
                            size="small"
                            label="New slug"
                            value={slug}
                            onChange={(e) => setSlug(e.target.value)}
                            autoFocus
                            helperText="Kebab-case, unique across your local agents."
                        />
                    </Box>
                ) : (
                    <Box
                        sx={{
                            p: 1.25,
                            borderRadius: 1.5,
                            // Use the theme `cloud` token so the surface flips
                            // correctly between light (#F0F0F0) and dark
                            // (#1F1F1F). The previous hardcoded `#F8F9FB`
                            // stayed light in dark mode and rendered as a
                            // bright rectangle inside the modal chrome.
                            bgcolor: COLOR.neutral.bg,
                            border: `1px solid ${COLOR.border.base}`,
                            fontSize: 13,
                            mb: 1.5,
                        }}
                    >
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                                local slug
                            </Typography>
                            <Typography
                                sx={{ fontSize: 12, fontFamily: '"JetBrains Mono", monospace' }}
                            >
                                {agent.id}
                            </Typography>
                        </Box>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                                catalog version
                            </Typography>
                            <Typography
                                sx={{ fontSize: 12, fontFamily: '"JetBrains Mono", monospace' }}
                            >
                                v{agent.version}
                            </Typography>
                        </Box>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
                            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary }}>
                                kind
                            </Typography>
                            <Typography
                                sx={{ fontSize: 12, fontFamily: '"JetBrains Mono", monospace' }}
                            >
                                {agent.kind_slug}
                            </Typography>
                        </Box>
                    </Box>
                )}
            </DialogContent>
            <DialogActions sx={{ px: 1.5, pb: 1.25 }}>
                <Button onClick={onClose} sx={{ textTransform: 'none' }} disabled={busy}>
                    Cancel
                </Button>
                <Button
                    variant="contained"
                    onClick={() => onConfirm(trimmed)}
                    disabled={!canSubmit}
                    sx={{
                        textTransform: 'none',
                        fontWeight: 600,
                        bgcolor: COLOR.brand.fill,
                        boxShadow: 'none',
                        '&:hover': { bgcolor: COLOR.brand.fillHover, boxShadow: 'none' },
                    }}
                >
                    {busy ? 'Adding…' : isRename ? 'Install at new slug' : 'Add to my agents'}
                </Button>
            </DialogActions>
        </Dialog>
    );
}

// Mounted only while the dialog is open, so closed modals on every catalog
// card don't fetch the full entry.
function InstallHints({ agentId }: { agentId: string }) {
    const { data: full } = useMarketplaceAgentFull(agentId);
    return <CliUnavailableAlert cli={full?.agent.cli} beforeInstall sx={{ mb: 1.5 }} />;
}
