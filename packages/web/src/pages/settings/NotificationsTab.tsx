import { Suspense, useEffect, useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Switch from '@mui/material/Switch';
import VisibilityOutlined from '@mui/icons-material/VisibilityOutlined';
import VisibilityOffOutlined from '@mui/icons-material/VisibilityOffOutlined';
import SendRounded from '@mui/icons-material/SendRounded';
import {
    EXTERNAL_NOTIFICATION_EVENT_KEYS,
    EXTERNAL_NOTIFICATION_EVENT_LABELS,
    type ExternalNotificationEventKey,
    type ExternalNotificationProvider,
} from '@atlas/shared';
import {
    PROVIDER_LABEL,
    usePreferences,
    useUpdatePreferences,
} from '../../hooks/usePreferences.js';
import { useCurrentUser } from '../../hooks/useAuth.js';
import { useToast } from '../../hooks/useToast.js';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/api.js';
import { ATLAS_PALETTE } from '../../theme/tokens.js';
import { SettingsSection } from './SettingsSection.js';
import { lazyNamed } from '../../utils/lazyNamed.js';

// Lazy: the assistant's hooks live with the Chat chunk, not Settings'.
const AssistantPrefsSection = lazyNamed(
    () => import('../assistant/AssistantPrefsSection.js'),
    'AssistantPrefsSection'
);
import { WebPushRow } from './WebPushRow.js';

const MONO = '"JetBrains Mono", monospace';

export function NotificationsTab() {
    const { data: prefs } = usePreferences();
    const me = useCurrentUser();
    const update = useUpdatePreferences();
    const toast = useToast();

    const qc = useQueryClient();
    const [provider, setProvider] = useState<ExternalNotificationProvider>(
        prefs?.notify_provider ?? 'telegram'
    );
    const [token, setToken] = useState('');
    const [chatId, setChatId] = useState(prefs?.notify_chat_id ?? '');
    const [webhookUrl, setWebhookUrl] = useState('');
    const [showToken, setShowToken] = useState(false);
    const [showWebhook, setShowWebhook] = useState(false);
    const [testing, setTesting] = useState(false);
    // GET /api/me/preferences never returns the token or webhook URL; the
    // `_set` booleans tell the UI whether one is stored. These transient
    // slots hold the one-shot value from the reveal endpoints and clear
    // after 30s (see the effect below).
    const [revealedToken, setRevealedToken] = useState<string | null>(null);
    const [revealedWebhook, setRevealedWebhook] = useState<string | null>(null);
    const tokenIsStored = prefs?.notify_token_set ?? false;
    const webhookIsStored = prefs?.notify_webhook_set ?? false;

    useEffect(() => {
        if (revealedToken === null) return;
        const t = setTimeout(() => setRevealedToken(null), 30_000);
        return () => clearTimeout(t);
    }, [revealedToken]);
    useEffect(() => {
        if (revealedWebhook === null) return;
        const t = setTimeout(() => setRevealedWebhook(null), 30_000);
        return () => clearTimeout(t);
    }, [revealedWebhook]);

    async function handleRevealToken(): Promise<void> {
        try {
            const res = await api.preferences.revealToken();
            setRevealedToken(res.value);
        } catch (err) {
            toast.show({
                message: 'Could not reveal token',
                detail: err instanceof Error ? err.message : String(err),
            });
        }
    }
    async function handleRevealWebhook(): Promise<void> {
        try {
            const res = await api.preferences.revealWebhook();
            setRevealedWebhook(res.value);
        } catch (err) {
            toast.show({
                message: 'Could not reveal webhook URL',
                detail: err instanceof Error ? err.message : String(err),
            });
        }
    }

    // Pill state is derived from preferences — survives reload, resets to "Untested"
    // whenever the user edits the token or chat ID (cleared in the service).
    const lastTestOk = prefs?.notify_last_test_ok;
    const endpointLabel = prefs?.notify_endpoint_label ?? null;
    const connection: 'unknown' | 'ok' | 'bad' =
        lastTestOk === 1 ? 'ok' : lastTestOk === 0 ? 'bad' : 'unknown';
    const connectionDetail =
        connection === 'ok'
            ? endpointLabel
                ? `Connected · ${endpointLabel}`
                : 'Connected · message delivered'
            : '';

    // Follow each saved value only when THAT value changes. Re-seeding every
    // field on any preferences refetch wiped whatever was being typed when an
    // unrelated save (provider switch, token blur) came back. Token and
    // webhook never round-trip (redacted), so they clear on their own save.
    const savedProvider = prefs?.notify_provider ?? 'telegram';
    const savedChatId = prefs?.notify_chat_id ?? '';
    useEffect(() => {
        setProvider(savedProvider);
    }, [savedProvider]);
    useEffect(() => {
        setChatId(savedChatId);
    }, [savedChatId]);

    function commitProvider(next: ExternalNotificationProvider) {
        // Follow the pick even when it needs no write: after a failed save the
        // select shows the unsaved provider, and choosing the saved one again
        // has to bring its fields back.
        setProvider(next);
        if (next === savedProvider) return;
        update.mutate(
            { notify_provider: next },
            { onSuccess: () => toast.show({ message: `Provider set to ${providerLabel(next)}` }) }
        );
    }

    function commitWebhookUrl() {
        // The webhook URL never comes back over the wire, so local `webhookUrl`
        // starts ''. Sending null for an untouched field would DESTROY the
        // stored ciphertext: only write when a new URL was actually typed.
        const trimmed = webhookUrl.trim();
        if (trimmed.length === 0) return;
        update.mutate(
            { notify_webhook: trimmed },
            {
                onSuccess: () => {
                    setWebhookUrl('');
                    toast.show({ message: 'Webhook URL saved' });
                },
            }
        );
    }

    // Button is enabled when there is anything to test — either the user
    // just typed a value in the input (local state) OR the server has one
    // stored (the `_set` booleans). The local-state slots for `token` and
    // `webhookUrl` are always empty on page load because the API never
    // returns those two fields; without
    // the OR-on-stored fallback, the button stayed disabled forever after
    // the audit landed even when a value was actually saved.
    // `chatId` is not a secret, so it round-trips normally on GET.
    const canTest =
        provider === 'email'
            ? true
            : provider === 'telegram'
              ? (!!token.trim() || tokenIsStored) && !!chatId.trim()
              : !!webhookUrl.trim() || webhookIsStored;

    const toggles = prefs?.notify_event_toggles ?? {};

    function isToggled(key: ExternalNotificationEventKey): boolean {
        // Most events default ON unless the Owner explicitly toggled off.
        // `terminal.waiting_for_input` defaults OFF (high-volume opt-in)
        // and requires an explicit `true` in the toggles map. Mirrors
        // shouldSendForEvent in api/services/external-notifications.ts.
        if (key === 'terminal.waiting_for_input') return toggles[key] === true;
        return toggles[key] !== false;
    }

    function setToggle(key: ExternalNotificationEventKey, value: boolean) {
        const next = { ...toggles, [key]: value };
        update.mutate(
            { notify_event_toggles: next },
            { onSuccess: () => toast.show({ message: 'Notification preferences saved' }) }
        );
    }

    function commitConnection() {
        // The token never comes back over the wire, so local `token` is either
        // '' (never typed / cleared after save) or a new value to store.
        // Sending null for a blank token would DESTROY the stored ciphertext
        // on every chat-ID edit, so only changed fields go in the batch.
        const trimmedToken = token.trim();
        const trimmedChatId = chatId.trim();
        const patch: { notify_token?: string; notify_chat_id?: string | null } = {};
        if (trimmedToken.length > 0) patch.notify_token = trimmedToken;
        if (trimmedChatId !== savedChatId) {
            patch.notify_chat_id = trimmedChatId || null;
        }
        if (Object.keys(patch).length === 0) return;
        update.mutate(patch, {
            onSuccess: () => {
                if (patch.notify_token) setToken('');
                toast.show({ message: 'Notification channel saved' });
            },
        });
    }

    async function handleTest() {
        setTesting(true);
        try {
            const r = await api.preferences.notifyTest();
            if (r.ok) {
                toast.show({ message: 'Test message sent' });
            } else {
                toast.show(
                    r.error
                        ? { message: 'Test failed', detail: r.error }
                        : { message: 'Test failed' }
                );
            }
        } catch (err) {
            // A failed send comes back as HTTP 400, which the client throws.
            toast.show({
                message: 'Test failed',
                detail: err instanceof Error ? err.message : String(err),
            });
        } finally {
            // The API persisted last_test_ok / endpoint_label either way;
            // refetch so the pill shows Connected or Not connected.
            await qc.invalidateQueries({ queryKey: ['preferences'] });
            setTesting(false);
        }
    }

    const detectedTimezone = useMemo(
        () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        []
    );

    // Auto-save timezone the first time the tab loads if not yet set, so the
    // quiet-hours math has a sensible default.
    const prefsLoaded = prefs !== undefined;
    useEffect(() => {
        if (prefs && !prefs.timezone) {
            update.mutate({ timezone: detectedTimezone });
        }
    }, [prefsLoaded]);

    // Quiet hours, reminders' daily / weekly / cron schedules and every time
    // the Reminders page shows run in this zone.
    const savedZone = prefs?.timezone ?? detectedTimezone;
    const [quietFrom, setQuietFrom] = useState(prefs?.quiet_hours_from ?? '22:00');
    const [quietTo, setQuietTo] = useState(prefs?.quiet_hours_to ?? '08:00');
    const quietEnabled = prefs?.quiet_hours_enabled ?? false;

    useEffect(() => {
        if (prefs?.quiet_hours_from) setQuietFrom(prefs.quiet_hours_from);
    }, [prefs?.quiet_hours_from]);
    useEffect(() => {
        if (prefs?.quiet_hours_to) setQuietTo(prefs.quiet_hours_to);
    }, [prefs?.quiet_hours_to]);

    // Terminal idle threshold (minutes). Server stores seconds; UI prefers
    // minutes because the practical range is 1-60.
    const idleMinutesFromSettings = Math.round((prefs?.terminal_idle_notify_seconds ?? 300) / 60);
    const [idleMinutes, setIdleMinutes] = useState(idleMinutesFromSettings);
    useEffect(() => {
        setIdleMinutes(idleMinutesFromSettings);
    }, [idleMinutesFromSettings]);

    function commitIdleMinutes() {
        if (idleMinutes === idleMinutesFromSettings) return;
        if (!Number.isFinite(idleMinutes) || idleMinutes < 1 || idleMinutes > 60) {
            setIdleMinutes(idleMinutesFromSettings); // revert invalid input
            return;
        }
        update.mutate(
            { terminal_idle_notify_seconds: idleMinutes * 60 },
            { onSuccess: () => toast.show({ message: 'Idle threshold saved' }) }
        );
    }

    function commitQuiet() {
        // Skip writes when the feature is off — the inputs are disabled in
        // that state, but onBlur can still fire if the toggle flips off
        // while a field is focused.
        if (!quietEnabled) return;
        const fromOk = /^([01]\d|2[0-3]):[0-5]\d$/.test(quietFrom);
        const toOk = /^([01]\d|2[0-3]):[0-5]\d$/.test(quietTo);
        if (!fromOk || !toOk) {
            // Don't leave an unsaved value looking saved: snap back and say why.
            setQuietFrom(prefs?.quiet_hours_from ?? '22:00');
            setQuietTo(prefs?.quiet_hours_to ?? '08:00');
            toast.show({
                message: 'Quiet hours not saved',
                detail: 'Use 24-hour HH:MM, e.g. 22:00.',
            });
            return;
        }
        if (quietFrom === prefs?.quiet_hours_from && quietTo === prefs?.quiet_hours_to) {
            return;
        }
        update.mutate(
            {
                quiet_hours_from: quietFrom,
                quiet_hours_to: quietTo,
                timezone: prefs?.timezone ?? detectedTimezone,
            },
            { onSuccess: () => toast.show({ message: 'Quiet hours saved' }) }
        );
    }

    function setQuietHoursEnabled(value: boolean) {
        // Flipping ON for the first time: also seed from/to/timezone in case
        // the row was created without them so the window applies immediately.
        const patch: {
            quiet_hours_enabled: boolean;
            quiet_hours_from?: string;
            quiet_hours_to?: string;
            timezone?: string;
        } = { quiet_hours_enabled: value };
        if (value) {
            if (!prefs?.quiet_hours_from) patch.quiet_hours_from = quietFrom;
            if (!prefs?.quiet_hours_to) patch.quiet_hours_to = quietTo;
            if (!prefs?.timezone) patch.timezone = detectedTimezone;
        }
        update.mutate(patch, {
            onSuccess: () =>
                toast.show({
                    message: value ? 'Quiet hours enabled' : 'Quiet hours disabled',
                }),
        });
    }

    return (
        <Box>
            <SettingsSection
                title="External Notification Channel"
                subtitle="Delivered via the outbound provider you configure below. Switch provider to change the transport."
            >
                <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                    <Row label="Provider">
                        <Select
                            size="small"
                            value={provider}
                            inputProps={{ 'aria-label': 'Notification provider' }}
                            onChange={(e) =>
                                commitProvider(e.target.value as ExternalNotificationProvider)
                            }
                            sx={{ minWidth: 240 }}
                        >
                            <MenuItem value="telegram">Telegram</MenuItem>
                            <MenuItem value="teams">Microsoft Teams</MenuItem>
                            <MenuItem value="slack">Slack</MenuItem>
                            <MenuItem value="email">Email</MenuItem>
                        </Select>
                    </Row>
                    <Divider />
                    {provider === 'telegram' && (
                        <>
                            <Row label="Bot Token *">
                                <TextField
                                    fullWidth
                                    size="small"
                                    type={showToken || revealedToken !== null ? 'text' : 'password'}
                                    value={revealedToken ?? token}
                                    onChange={(e) => {
                                        // Editing clears any active reveal.
                                        setRevealedToken(null);
                                        setToken(e.target.value);
                                    }}
                                    onBlur={commitConnection}
                                    placeholder={
                                        tokenIsStored && !token
                                            ? '••••  Stored — use the eye to reveal, or type to replace'
                                            : '123456789:ABC-def…'
                                    }
                                    slotProps={{
                                        input: {
                                            // If a revealed value is displayed, prevent
                                            // accidental edits — Owner explicitly
                                            // hides or waits for auto-mask. This MUST
                                            // live in `slotProps.input`: MUI v7 ignores
                                            // the deprecated `InputProps` entirely once
                                            // `slotProps.input` is present, so the
                                            // read-only guard silently did nothing here
                                            // and one stray keystroke on a revealed
                                            // token committed a mangled value on blur.
                                            readOnly: revealedToken !== null,
                                            endAdornment: (
                                                <InputAdornment position="end">
                                                    <IconButton
                                                        size="small"
                                                        // Keep focus in the field: a blur
                                                        // saves, so clicking the eye to check
                                                        // a typed value would commit it.
                                                        onMouseDown={(e) => e.preventDefault()}
                                                        onClick={() => {
                                                            // Enterprise read model:
                                                            //   - Empty typed + stored value → fetch reveal
                                                            //   - Otherwise → toggle local show
                                                            if (tokenIsStored && !token) {
                                                                if (revealedToken !== null) {
                                                                    setRevealedToken(null);
                                                                } else {
                                                                    void handleRevealToken();
                                                                }
                                                            } else {
                                                                setShowToken((v) => !v);
                                                            }
                                                        }}
                                                        aria-label={
                                                            showToken || revealedToken !== null
                                                                ? 'Hide token'
                                                                : 'Reveal token'
                                                        }
                                                        sx={{ color: ATLAS_PALETTE.slate60 }}
                                                    >
                                                        {showToken || revealedToken !== null ? (
                                                            <VisibilityOffOutlined
                                                                sx={{ fontSize: 18 }}
                                                            />
                                                        ) : (
                                                            <VisibilityOutlined
                                                                sx={{ fontSize: 18 }}
                                                            />
                                                        )}
                                                    </IconButton>
                                                </InputAdornment>
                                            ),
                                        },

                                        htmlInput: {
                                            'aria-label': 'Telegram bot token',
                                            style: {
                                                fontFamily: showToken ? MONO : 'inherit',
                                                fontSize: 13,
                                                letterSpacing: showToken ? 'normal' : '0.05em',
                                            },
                                        },
                                    }}
                                />
                            </Row>
                            <Divider />
                            <Row label="Chat ID *">
                                <TextField
                                    fullWidth
                                    size="small"
                                    value={chatId}
                                    onChange={(e) => setChatId(e.target.value)}
                                    onBlur={commitConnection}
                                    placeholder="-100123456789"
                                    slotProps={{
                                        htmlInput: {
                                            'aria-label': 'Telegram chat ID',
                                            style: { fontFamily: MONO, fontSize: 13 },
                                        },
                                    }}
                                />
                            </Row>
                            <Divider />
                            <Typography
                                sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, px: 2, py: 1 }}
                            >
                                Message this bot to chat with the Atlas Assistant (when your admin
                                has set it up). It only answers this chat ID.
                            </Typography>
                            <Divider />
                        </>
                    )}
                    {provider === 'email' && (
                        <>
                            <Row label="Sent to">
                                <Typography sx={{ fontFamily: MONO, fontSize: 13 }}>
                                    {me?.email}
                                </Typography>
                            </Row>
                            <Typography
                                sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60, px: 2, py: 1 }}
                            >
                                Uses the mail server your admin set under Admin → Email. Send a test
                                to confirm it works.
                            </Typography>
                            <Divider />
                        </>
                    )}
                    {(provider === 'teams' || provider === 'slack') && (
                        <>
                            <Row label="Webhook URL *">
                                <TextField
                                    fullWidth
                                    size="small"
                                    type={
                                        showWebhook || revealedWebhook !== null
                                            ? 'text'
                                            : 'password'
                                    }
                                    value={revealedWebhook ?? webhookUrl}
                                    onChange={(e) => {
                                        setRevealedWebhook(null);
                                        setWebhookUrl(e.target.value);
                                    }}
                                    onBlur={commitWebhookUrl}
                                    placeholder={
                                        webhookIsStored && !webhookUrl
                                            ? '••••  Stored — use the eye to reveal, or type to replace'
                                            : provider === 'slack'
                                              ? 'https://hooks.slack.com/services/…'
                                              : 'https://…powerautomate.com/…/triggers/manual/paths/invoke?…sig=…'
                                    }
                                    slotProps={{
                                        input: {
                                            // Same as the token field above: `readOnly`
                                            // has to be here, not on `InputProps`, or
                                            // MUI v7 drops it.
                                            readOnly: revealedWebhook !== null,
                                            endAdornment: (
                                                <InputAdornment position="end">
                                                    <IconButton
                                                        size="small"
                                                        // Keep focus in the field: a blur
                                                        // saves, so clicking the eye to check
                                                        // a typed value would commit it.
                                                        onMouseDown={(e) => e.preventDefault()}
                                                        onClick={() => {
                                                            if (webhookIsStored && !webhookUrl) {
                                                                if (revealedWebhook !== null) {
                                                                    setRevealedWebhook(null);
                                                                } else {
                                                                    void handleRevealWebhook();
                                                                }
                                                            } else {
                                                                setShowWebhook((v) => !v);
                                                            }
                                                        }}
                                                        aria-label={
                                                            showWebhook || revealedWebhook !== null
                                                                ? 'Hide webhook URL'
                                                                : 'Reveal webhook URL'
                                                        }
                                                        sx={{ color: ATLAS_PALETTE.slate60 }}
                                                    >
                                                        {showWebhook || revealedWebhook !== null ? (
                                                            <VisibilityOffOutlined
                                                                sx={{ fontSize: 18 }}
                                                            />
                                                        ) : (
                                                            <VisibilityOutlined
                                                                sx={{ fontSize: 18 }}
                                                            />
                                                        )}
                                                    </IconButton>
                                                </InputAdornment>
                                            ),
                                        },

                                        htmlInput: {
                                            'aria-label':
                                                provider === 'slack'
                                                    ? 'Slack webhook URL'
                                                    : 'Teams webhook URL',
                                            style: {
                                                fontFamily:
                                                    showWebhook || revealedWebhook !== null
                                                        ? MONO
                                                        : 'inherit',
                                                fontSize: 13,
                                                letterSpacing:
                                                    showWebhook || revealedWebhook !== null
                                                        ? 'normal'
                                                        : '0.05em',
                                            },
                                        },
                                    }}
                                />
                            </Row>
                            <Divider />
                        </>
                    )}
                    <Row label="Connection">
                        <Box
                            sx={{
                                display: 'flex',
                                flexDirection: { xs: 'column', sm: 'row' },
                                alignItems: { xs: 'flex-start', sm: 'center' },
                                gap: 2,
                                flexWrap: 'wrap',
                            }}
                        >
                            <Box
                                sx={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 1,
                                    bgcolor:
                                        connection === 'ok'
                                            ? 'rgba(49,171,70,.12)'
                                            : connection === 'bad'
                                              ? 'rgba(220,38,38,.10)'
                                              : ATLAS_PALETTE.slate08,
                                    color:
                                        connection === 'ok'
                                            ? ATLAS_PALETTE.success
                                            : connection === 'bad'
                                              ? ATLAS_PALETTE.error
                                              : ATLAS_PALETTE.slate60,
                                    fontSize: 12,
                                    fontWeight: 600,
                                    px: 2,
                                    py: 0.5,
                                    borderRadius: '9999px',
                                }}
                            >
                                <Box
                                    sx={{
                                        width: 6,
                                        height: 6,
                                        borderRadius: '50%',
                                        bgcolor:
                                            connection === 'ok'
                                                ? ATLAS_PALETTE.success
                                                : connection === 'bad'
                                                  ? ATLAS_PALETTE.error
                                                  : ATLAS_PALETTE.slate40,
                                    }}
                                />
                                {connection === 'ok'
                                    ? connectionDetail
                                    : connection === 'bad'
                                      ? 'Not connected'
                                      : 'Untested'}
                            </Box>
                            <Button
                                variant="outlined"
                                startIcon={<SendRounded sx={{ fontSize: 14 }} />}
                                onClick={() => void handleTest()}
                                disabled={!canTest || testing}
                                sx={{ textTransform: 'none' }}
                            >
                                {testing ? 'Sending…' : 'Send Test Message'}
                            </Button>
                        </Box>
                    </Row>
                </Box>
            </SettingsSection>

            <SettingsSection
                title="Browser Push"
                subtitle="Get a native browser notification for Atlas events on this device. It follows the same per-event switches and quiet hours as Telegram, Teams, Slack and Email."
            >
                <WebPushRow />
            </SettingsSection>

            <SettingsSection
                title="Per-Event Notifications"
                subtitle="Each switch controls Telegram, Teams, Slack or Email and browser push for that event. In-app notifications are always created; a send skipped here shows as Skipped in the Notification Log."
            >
                <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                    {EXTERNAL_NOTIFICATION_EVENT_KEYS.map((key, i) => {
                        const meta = EXTERNAL_NOTIFICATION_EVENT_LABELS[key];
                        return (
                            <Box
                                key={key}
                                sx={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 3,
                                    py: 2,
                                    borderTop:
                                        i === 0 ? 'none' : `1px solid ${ATLAS_PALETTE.slate06}`,
                                }}
                            >
                                <Box>
                                    <Typography
                                        sx={{
                                            fontSize: 13,
                                            fontWeight: 500,
                                            color: ATLAS_PALETTE.slate,
                                        }}
                                    >
                                        {meta.title}
                                    </Typography>
                                    <Typography
                                        sx={{
                                            fontFamily: MONO,
                                            fontSize: 11,
                                            color: ATLAS_PALETTE.slate60,
                                            mt: 0.25,
                                        }}
                                    >
                                        {meta.sub}
                                    </Typography>
                                </Box>
                                <Switch
                                    checked={isToggled(key)}
                                    onChange={(_, v) => setToggle(key, v)}
                                    color="success"
                                    slotProps={{ input: { 'aria-label': meta.title } }}
                                />
                            </Box>
                        );
                    })}
                </Box>
            </SettingsSection>

            <SettingsSection
                title="Quiet Hours"
                subtitle="During quiet hours, Telegram, Teams, Slack and Email messages and browser push are held and sent when the window ends, marked with the time they were raised. In-app notifications still arrive right away. Set From and To to the same time to turn the window off."
            >
                <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                    <Row label="Enable">
                        <Box
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 3,
                            }}
                        >
                            <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>
                                {!quietEnabled
                                    ? 'Off — external notifications deliver at any hour.'
                                    : quietFrom === quietTo
                                      ? 'From and To are the same, so there is no quiet window.'
                                      : 'External notifications are held between the times below.'}
                            </Typography>
                            <Switch
                                checked={quietEnabled}
                                onChange={(_, v) => setQuietHoursEnabled(v)}
                                color="success"
                                slotProps={{ input: { 'aria-label': 'Quiet hours' } }}
                            />
                        </Box>
                    </Row>
                    <Divider />
                    <Row label="From">
                        <TextField
                            size="small"
                            value={quietFrom}
                            onChange={(e) => setQuietFrom(e.target.value)}
                            onBlur={commitQuiet}
                            placeholder="22:00"
                            disabled={!quietEnabled}
                            sx={{ maxWidth: 160 }}
                            slotProps={{
                                htmlInput: {
                                    'aria-label': 'Quiet hours from',
                                    style: { fontFamily: MONO, fontSize: 13, maxWidth: 120 },
                                },
                            }}
                        />
                    </Row>
                    <Divider />
                    <Row label="To">
                        <TextField
                            size="small"
                            value={quietTo}
                            onChange={(e) => setQuietTo(e.target.value)}
                            onBlur={commitQuiet}
                            placeholder="08:00"
                            disabled={!quietEnabled}
                            sx={{ maxWidth: 160 }}
                            slotProps={{
                                htmlInput: {
                                    'aria-label': 'Quiet hours to',
                                    style: { fontFamily: MONO, fontSize: 13, maxWidth: 120 },
                                },
                            }}
                        />
                    </Row>
                    <Divider />
                    <Row label="Time Zone">
                        <Box
                            sx={{
                                display: 'flex',
                                alignItems: 'center',
                                flexWrap: 'wrap',
                                gap: 2,
                            }}
                        >
                            <Typography
                                data-testid="owner-timezone"
                                sx={{ fontFamily: MONO, fontSize: 13, color: ATLAS_PALETTE.slate }}
                            >
                                {savedZone}
                            </Typography>
                            {savedZone === detectedTimezone ? (
                                <Typography sx={{ fontSize: 11, color: ATLAS_PALETTE.slate60 }}>
                                    (this device&apos;s zone)
                                </Typography>
                            ) : (
                                <>
                                    <Typography sx={{ fontSize: 11, color: ATLAS_PALETTE.slate60 }}>
                                        (this device is in {detectedTimezone})
                                    </Typography>
                                    <Button
                                        size="small"
                                        variant="outlined"
                                        onClick={() =>
                                            update.mutate(
                                                { timezone: detectedTimezone },
                                                {
                                                    onSuccess: () =>
                                                        toast.show({
                                                            message: `Time zone set to ${detectedTimezone}`,
                                                        }),
                                                }
                                            )
                                        }
                                        sx={{ textTransform: 'none' }}
                                    >
                                        Use {detectedTimezone}
                                    </Button>
                                </>
                            )}
                        </Box>
                    </Row>
                </Box>
            </SettingsSection>

            <SettingsSection
                title="Terminal Idle Notifications"
                subtitle="When a Terminal session sees no PTY output and no keystrokes for this many minutes, Atlas fires a 'needs you' notification (in-app + web push). Lower = faster reminders, higher = fewer false alarms during long-running commands."
            >
                <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                    <Row label="Threshold (minutes)">
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                            <TextField
                                size="small"
                                type="number"
                                value={idleMinutes}
                                onChange={(e) => setIdleMinutes(Number(e.target.value))}
                                onBlur={commitIdleMinutes}
                                sx={{ width: 90 }}
                                slotProps={{
                                    htmlInput: {
                                        'aria-label': 'Terminal idle threshold in minutes',
                                        min: 1,
                                        max: 60,
                                        step: 1,
                                    },
                                }}
                            />
                            <Typography sx={{ fontSize: 12, color: ATLAS_PALETTE.slate60 }}>
                                Valid range 1&ndash;60 min. Default 5 min.
                            </Typography>
                        </Box>
                    </Row>
                </Box>
            </SettingsSection>

            <Suspense fallback={null}>
                <AssistantPrefsSection />
            </Suspense>
        </Box>
    );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <Box
            sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', md: '180px 1fr' },
                gap: { xs: 1, md: 4 },
                alignItems: { xs: 'stretch', md: 'center' },
                py: 2,
            }}
        >
            <Typography
                sx={{
                    fontSize: 13,
                    color: ATLAS_PALETTE.slate60,
                    fontWeight: 500,
                }}
            >
                {label}
            </Typography>
            <Box sx={{ minWidth: 0 }}>{children}</Box>
        </Box>
    );
}

function Divider() {
    return <Box sx={{ borderTop: `1px solid ${ATLAS_PALETTE.slate06}` }} />;
}

function providerLabel(p: ExternalNotificationProvider): string {
    return PROVIDER_LABEL[p];
}
