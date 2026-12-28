import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Link from '@mui/material/Link';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogTitle from '@mui/material/DialogTitle';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import VisibilityOutlined from '@mui/icons-material/VisibilityOutlined';
import VisibilityOffOutlined from '@mui/icons-material/VisibilityOffOutlined';
import type { IJiraConfig } from '@atlas/shared';
import type { JiraConfigUpdate } from '../../api/api.js';
import { FormRow } from '../../components/FormSection.js';
import {
    useDisconnectJira,
    useJiraConfig,
    useRevealJiraToken,
    useSyncJira,
    useTestJira,
    useUpdateJiraConfig,
} from '../../hooks/useJira.js';
import { useConnections } from '../../hooks/useConnections.js';
import { useToast } from '../../hooks/useToast.js';
import { COLOR } from '../../theme/colors.js';
import { font } from '@sspart/core/tokens';
import { SettingsSection } from './SettingsSection.js';

export function JiraTab() {
    const { data: cfg } = useJiraConfig();
    // Mount the form only once the saved config is in, so its fields start from it.
    return cfg ? <JiraForm cfg={cfg} /> : null;
}

function JiraForm({ cfg }: { cfg: IJiraConfig }) {
    const update = useUpdateJiraConfig();
    const test = useTestJira();
    const sync = useSyncJira();
    const disconnect = useDisconnectJira();
    const [confirmDisconnect, setConfirmDisconnect] = useState(false);
    const toast = useToast();
    const [siteUrl, setSiteUrl] = useState(cfg.site_url ?? '');
    const [email, setEmail] = useState(cfg.email ?? '');
    const [token, setToken] = useState('');
    // The stored token is fetched on demand, never with the config.
    const [revealed, setRevealed] = useState<string | null>(null);
    const reveal = useRevealJiraToken();
    const [interval, setIntervalMinutes] = useState(String(cfg.poll_interval_minutes));
    const [extra, setExtra] = useState(cfg.extra_fields.join(', '));
    // ADR 0057 — an Atlassian OAuth connection is a Jira connection, and wins over the API token.
    const atlassian = useConnections().data?.find((c) => c.provider === 'atlassian');
    const connected = cfg.api_token_set || !!atlassian?.connected;

    function save(patch: JiraConfigUpdate, message = 'Jira settings saved') {
        const hadToken = cfg.api_token_set;
        update.mutate(patch, {
            onSuccess: (next) =>
                // The API drops the token when the site or email moves without
                // a new one; say so, or the bridge just stops working later.
                hadToken && !next.api_token_set
                    ? toast.show({
                          message: 'API token cleared',
                          detail: 'The site or email changed. Paste the API token for this account again.',
                      })
                    : toast.show({ message }),
            onError: (err) => toast.show({ message: 'Could not save', detail: err.message }),
        });
    }

    function commitText(field: 'site_url' | 'email', value: string) {
        const next = value.trim() || null;
        if (next !== cfg[field]) save({ [field]: next });
    }

    // Reveal fetches the stored token; there is no local unmask mode, because
    // every field on this form saves on blur — clicking the eye commits what you
    // typed first, so "show me what I'm about to save" can never happen here.
    function toggleReveal() {
        if (revealed !== null) {
            setRevealed(null);
            return;
        }
        reveal.mutate(undefined, {
            onSuccess: (r) => setRevealed(r.value),
            onError: (err) => toast.show({ message: 'Could not reveal', detail: err.message }),
        });
    }

    function commitToken() {
        if (!token.trim()) return;
        // Sent with the site and email: the API drops a stored token whenever
        // either changes without one, so they must land together.
        save(
            {
                api_token: token.trim(),
                site_url: siteUrl.trim() || null,
                email: email.trim() || null,
            },
            'API token saved'
        );
        setToken('');
    }

    function commitInterval() {
        const minutes = Number(interval);
        if (!Number.isInteger(minutes) || minutes < 5) {
            setIntervalMinutes(String(cfg.poll_interval_minutes));
            return;
        }
        if (minutes !== cfg.poll_interval_minutes) save({ poll_interval_minutes: minutes });
    }

    function commitExtra() {
        const fields = extra
            .split(',')
            .map((f) => f.trim())
            .filter(Boolean);
        if (fields.join('\n') !== cfg.extra_fields.join('\n')) save({ extra_fields: fields });
    }

    function runTest() {
        test.mutate(undefined, {
            onSuccess: (r) => toast.show({ message: `Connected to Jira as ${r.display_name}` }),
            onError: (err) =>
                toast.show({ message: 'Jira connection failed', detail: err.message }),
        });
    }

    function runDisconnect() {
        disconnect.mutate(undefined, {
            onSuccess: () => {
                setSiteUrl('');
                setEmail('');
                setToken('');
                setRevealed(null);
                setConfirmDisconnect(false);
                toast.show({ message: 'Disconnected from Jira' });
            },
            onError: (err) => toast.show({ message: 'Could not disconnect', detail: err.message }),
        });
    }

    function runSync() {
        sync.mutate(undefined, {
            onSuccess: (r) =>
                toast.show({
                    message: `Jira sync: ${r.imported} imported, ${r.comments_posted} comment(s) posted`,
                }),
            onError: (err) => toast.show({ message: 'Jira sync failed', detail: err.message }),
        });
    }

    return (
        <Box>
            <Alert severity={atlassian?.connected ? 'success' : 'info'} sx={{ mb: 2 }}>
                {atlassian?.connected
                    ? `Jira uses your Atlassian connection${atlassian.account_name ? ` (${atlassian.account_name})` : ''}${atlassian.site_url ? ` on ${atlassian.site_url}` : ''}. `
                    : 'Connect Atlassian with one click instead of pasting an API token. '}
                <Link component={RouterLink} to="/settings?tab=connections">
                    Open Connections
                </Link>
            </Alert>
            {/* The Atlassian connection replaces the token, so the form only shows without it. */}
            {!atlassian?.connected && (
                <SettingsSection
                    title="Your Jira connection"
                    subtitle="Your Atlassian site, your account and your API token from id.atlassian.com → Security → API tokens. The sources you add sync as you, so issues are read and progress is posted with your Jira account. The token is stored encrypted; the eye reveals it on demand and every reveal is logged."
                >
                    <FormRow label="Site URL">
                        <TextField
                            slotProps={{ htmlInput: { 'aria-label': 'Site URL' } }}
                            fullWidth
                            size="small"
                            value={siteUrl}
                            placeholder="https://your-site.atlassian.net"
                            onChange={(e) => setSiteUrl(e.target.value)}
                            onBlur={() => commitText('site_url', siteUrl)}
                        />
                    </FormRow>
                    <FormRow label="Email">
                        <TextField
                            slotProps={{ htmlInput: { 'aria-label': 'Email' } }}
                            fullWidth
                            size="small"
                            type="email"
                            value={email}
                            placeholder="you@example.com"
                            onChange={(e) => setEmail(e.target.value)}
                            onBlur={() => commitText('email', email)}
                        />
                    </FormRow>
                    <FormRow label="API token">
                        <TextField
                            fullWidth
                            size="small"
                            type={revealed !== null ? 'text' : 'password'}
                            autoComplete="off"
                            value={revealed ?? token}
                            placeholder={
                                cfg.api_token_set
                                    ? 'Stored. Type to replace.'
                                    : 'Paste your Jira API token'
                            }
                            onChange={(e) => {
                                setRevealed(null);
                                setToken(e.target.value);
                            }}
                            onBlur={commitToken}
                            slotProps={{
                                htmlInput: {
                                    'aria-label': 'Jira API token',
                                    readOnly: revealed !== null,
                                },
                                input: {
                                    endAdornment: (
                                        <InputAdornment position="end">
                                            <Tooltip
                                                // Sits over Test connection; never swallow its click.
                                                disableInteractive
                                                title={
                                                    revealed !== null
                                                        ? 'Hide token'
                                                        : 'Reveal the stored token'
                                                }
                                            >
                                                <span>
                                                    <IconButton
                                                        size="small"
                                                        aria-label={
                                                            revealed !== null
                                                                ? 'Hide Jira token'
                                                                : 'Reveal Jira token'
                                                        }
                                                        disabled={
                                                            reveal.isPending || !cfg.api_token_set
                                                        }
                                                        onClick={toggleReveal}
                                                    >
                                                        {revealed !== null ? (
                                                            <VisibilityOffOutlined
                                                                sx={{ fontSize: 18 }}
                                                            />
                                                        ) : (
                                                            <VisibilityOutlined
                                                                sx={{ fontSize: 18 }}
                                                            />
                                                        )}
                                                    </IconButton>
                                                </span>
                                            </Tooltip>
                                        </InputAdornment>
                                    ),
                                },
                            }}
                        />
                    </FormRow>
                    <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, pt: 0.5 }}>
                        {(cfg.api_token_set || cfg.site_url || cfg.email) && (
                            <Button
                                variant="text"
                                size="small"
                                color="error"
                                onClick={() => setConfirmDisconnect(true)}
                            >
                                Disconnect
                            </Button>
                        )}
                        <Button
                            variant="outlined"
                            size="small"
                            onClick={runTest}
                            disabled={test.isPending || !connected}
                        >
                            {test.isPending ? 'Testing…' : 'Test connection'}
                        </Button>
                    </Box>
                </SettingsSection>
            )}

            <SettingsSection
                title="Import"
                subtitle="Every poll runs the JQL of each source you own and turns each new issue into a Task, with its description, comments and fields. Progress and the final PRs are posted back as Jira comments from your account; a Task reaching Done moves its issue to Done. Sources live on each project — open a project and its Jira tab to add a query, the workflow that works it, and the repos it touches."
                rightAdornment={
                    <Switch
                        checked={cfg.enabled}
                        onChange={(e) =>
                            save(
                                { enabled: e.target.checked },
                                e.target.checked ? 'Jira sync on' : 'Jira sync off'
                            )
                        }
                        slotProps={{ input: { 'aria-label': 'Jira sync enabled' } }}
                    />
                }
            >
                <FormRow label="Poll every">
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                        <TextField
                            size="small"
                            type="number"
                            value={interval}
                            onChange={(e) => setIntervalMinutes(e.target.value)}
                            onBlur={commitInterval}
                            slotProps={{
                                htmlInput: { min: 5, 'aria-label': 'Poll interval in minutes' },
                            }}
                            sx={{ width: 120 }}
                        />
                        <Typography
                            component="span"
                            sx={{ fontSize: 13, color: COLOR.text.secondary }}
                        >
                            minutes
                        </Typography>
                    </Box>
                </FormRow>
                <FormRow label="Extra fields">
                    <TextField
                        slotProps={{ htmlInput: { 'aria-label': 'Extra fields' } }}
                        fullWidth
                        size="small"
                        value={extra}
                        placeholder="Acceptance Criteria, customfield_10016"
                        helperText="Comma-separated Jira field names or ids to copy into the Task."
                        onChange={(e) => setExtra(e.target.value)}
                        onBlur={commitExtra}
                    />
                </FormRow>
                <Box
                    sx={{ display: 'flex', alignItems: 'center', gap: 1, pt: 0.5, flexWrap: 'wrap' }}
                >
                    <Typography
                        sx={{
                            // Phones: full row, so Sync now drops to its own line.
                            flex: { xs: '1 1 100%', sm: 1 },
                            minWidth: 200,
                            fontSize: 12.5,
                            color:
                                cfg.last_sync_ok === false
                                    ? COLOR.error.text
                                    : COLOR.text.secondary,
                        }}
                    >
                        {cfg.last_sync_at ? (
                            <>
                                Last sync{' '}
                                <Box
                                    component="span"
                                    sx={{ fontFamily: font.mono }}
                                >
                                    {new Date(cfg.last_sync_at).toLocaleString()}
                                </Box>
                                {cfg.last_sync_message ? ` · ${cfg.last_sync_message}` : ''}
                            </>
                        ) : (
                            'Not synced yet'
                        )}
                    </Typography>
                    <Button
                        variant="contained"
                        size="small"
                        onClick={runSync}
                        disabled={sync.isPending || !connected || !cfg.enabled}
                        title={
                            cfg.enabled
                                ? undefined
                                : 'Turn on Import to sync — a sync writes comments to the matched Jira issues.'
                        }
                    >
                        {sync.isPending ? 'Syncing…' : 'Sync now'}
                    </Button>
                </Box>
            </SettingsSection>

            <Dialog open={confirmDisconnect} onClose={() => setConfirmDisconnect(false)}>
                <DialogTitle>Disconnect Jira?</DialogTitle>
                <DialogContent>
                    <DialogContentText>
                        Atlas forgets your site, email and API token and stops syncing your sources.
                        Imported Tasks, your sources, the poll interval and extra fields stay, so
                        you can reconnect later.
                    </DialogContentText>
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setConfirmDisconnect(false)}>Cancel</Button>
                    <Button
                        color="error"
                        variant="contained"
                        onClick={runDisconnect}
                        disabled={disconnect.isPending}
                    >
                        Disconnect
                    </Button>
                </DialogActions>
            </Dialog>
        </Box>
    );
}
