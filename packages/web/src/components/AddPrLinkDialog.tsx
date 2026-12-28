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
import {
    bitbucketDcPrUrlRe,
    bitbucketPrUrlRe,
    githubPrUrlRe,
    gitlabMrUrlRe,
} from '../utils/githubUrls.js';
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
    const dcHost = settings?.bitbucket_dc_host ?? '';

    function handleClose() {
        if (createLink.isPending) return;
        setUrl('');
        setError(null);
        onClose();
    }

    async function handleSubmit() {
        const trimmed = url.trim();
        // Same check the server runs; doing it here shows the error before the round-trip.
        if (
            !githubPrUrlRe(host).test(trimmed) &&
            !(gitlabHost && gitlabMrUrlRe(gitlabHost).test(trimmed)) &&
            !bitbucketPrUrlRe().test(trimmed) &&
            !(dcHost && bitbucketDcPrUrlRe(dcHost).test(trimmed))
        ) {
            // Shapes mirror the server's urlShape(); a host unknown until settings answer is left out.
            const shapes = [
                `https://${host}/<owner>/<repo>/pull/<number>`,
                ...(gitlabHost
                    ? [`https://${gitlabHost}/<group>/<project>/-/merge_requests/<number>`]
                    : []),
                'https://bitbucket.org/<workspace>/<repo>/pull-requests/<number>',
                ...(dcHost
                    ? [`https://${dcHost}/projects/<KEY>/repos/<repo>/pull-requests/<number>`]
                    : []),
            ];
            setError(`Enter a pull request URL — ${shapes.join(' or ')}`);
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
            aria-labelledby="add-pr-link-title"
            slotProps={{
                paper: { sx: { width: 520, maxWidth: '90vw', borderRadius: 2 } },
            }}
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
                        <Typography id="add-pr-link-title" sx={{ fontSize: 16, fontWeight: 600 }}>
                            Add PR link
                        </Typography>
                        <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>
                            Attach a pull request or merge request from a configured git host.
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
                    error={Boolean(error)}
                    helperText={error ?? ' '}
                    disabled={createLink.isPending}
                    slotProps={{
                        htmlInput: { 'aria-label': 'Pull request URL' },
                    }}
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
