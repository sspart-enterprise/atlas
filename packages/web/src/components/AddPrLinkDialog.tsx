import { useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import CloseRounded from '@mui/icons-material/CloseRounded';
import type { IssueType } from '@atlas/shared';
import { useCreateIssueExternalLink } from '../hooks/useIssueExternalLinks.js';
import { useToast } from '../hooks/useToast.js';
import { useSettings } from '../hooks/useSettings.js';
import { githubPrUrlRe, gitlabMrUrlRe } from '../utils/githubUrls.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';

interface Props {
    open: boolean;
    onClose: () => void;
    issueType: IssueType;
    issueId: string;
}

export function AddPrLinkDialog({ open, onClose, issueType, issueId }: Props) {
    const [url, setUrl] = useState('');
    const [error, setError] = useState<string | null>(null);
    const createLink = useCreateIssueExternalLink(issueType, issueId);
    const toast = useToast();
    const settings = useSettings().data;
    const host = settings?.github_host ?? 'github.com';
    // Empty until settings load: matches no MR URL rather than guessing a host.
    const gitlabHost = settings?.gitlab_host ?? '';

    function handleClose() {
        if (createLink.isPending) return;
        setUrl('');
        setError(null);
        onClose();
    }

    async function handleSubmit() {
        const trimmed = url.trim();
        // Same check the server runs; doing it here shows the error before the round-trip.
        if (!githubPrUrlRe(host).test(trimmed) && !(gitlabHost && gitlabMrUrlRe(gitlabHost).test(trimmed))) {
            // Until settings answer there is no GitLab host to name, so no `https:///`.
            setError(
                gitlabHost
                    ? `Enter a pull request URL — https://${host}/<owner>/<repo>/pull/<number> or https://${gitlabHost}/<group>/<project>/-/merge_requests/<number>`
                    : `Enter a pull request URL — https://${host}/<owner>/<repo>/pull/<number>`
            );
            return;
        }
        setError(null);
        try {
            await createLink.mutateAsync({ url: trimmed });
            toast.show({ message: 'PR link added', detail: trimmed });
            setUrl('');
            onClose();
        } catch (err) {
            setError((err as Error).message);
        }
    }

    return (
        <Dialog
            open={open}
            onClose={handleClose}
            PaperProps={{ sx: { width: 520, maxWidth: '90vw', borderRadius: 2 } }}
        >
            <Box sx={{ p: 3 }}>
                <Box
                    sx={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        mb: 2,
                    }}
                >
                    <Box>
                        <Typography sx={{ fontSize: 16, fontWeight: 600 }}>Add PR link</Typography>
                        <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>
                            Attach a GitHub pull request or a GitLab merge request to this item.
                        </Typography>
                    </Box>
                    <IconButton
                        size="small"
                        onClick={handleClose}
                        aria-label="Close add PR link dialog"
                    >
                        <CloseRounded sx={{ fontSize: 18 }} />
                    </IconButton>
                </Box>
                <TextField
                    fullWidth
                    autoFocus
                    size="small"
                    placeholder={`https://${host}/owner/repo/pull/123`}
                    value={url}
                    onChange={(e) => {
                        setUrl(e.target.value);
                        if (error) setError(null);
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSubmit();
                    }}
                    inputProps={{ 'aria-label': 'Pull request URL' }}
                    error={Boolean(error)}
                    helperText={error ?? ' '}
                    disabled={createLink.isPending}
                />
                <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, mt: 1 }}>
                    <Button
                        onClick={handleClose}
                        disabled={createLink.isPending}
                        sx={{ textTransform: 'none' }}
                    >
                        Cancel
                    </Button>
                    <Button
                        variant="contained"
                        onClick={() => void handleSubmit()}
                        disabled={createLink.isPending || url.trim().length === 0}
                        sx={{ textTransform: 'none' }}
                    >
                        {createLink.isPending ? 'Adding…' : 'Add link'}
                    </Button>
                </Box>
            </Box>
        </Dialog>
    );
}
