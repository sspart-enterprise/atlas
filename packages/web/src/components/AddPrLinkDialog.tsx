import { useState } from 'react';
import TextField from '@mui/material/TextField';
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
import { SspartButton } from '@sspart/ui/button';
import { SspartDialog } from '@sspart/ui/overlays';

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
        <SspartDialog
            open={open}
            onClose={handleClose}
            title='Add PR link'
            description='Attach a pull request or merge request from a configured git host.'
            actions={<>
                <SspartButton
                    tone='neutral'
                    variant='ghost'
                    onClick={handleClose}
                    disabled={createLink.isPending}>
                    Cancel
                </SspartButton>
                <SspartButton
                    onClick={() => void handleSubmit()}
                    disabled={createLink.isPending || url.trim().length === 0}>
                    {createLink.isPending ? 'Adding…' : 'Add link'}
                </SspartButton>
            </>}>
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
        </SspartDialog>
    );
}
