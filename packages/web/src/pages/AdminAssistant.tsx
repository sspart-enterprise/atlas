import { Suspense, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { AssistantProvider, IAssistantSettings } from '@atlas/shared';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import {
    useAssistantSettings,
    useClearAssistantKey,
    useSaveAssistantSettings,
    useTestAssistant,
} from '../hooks/useChat.js';
import { useToast } from '../hooks/useToast.js';
import { COLOR } from '../theme/colors.js';
import { NotFound } from './NotFound.js';
import { SettingsSection } from './settings/SettingsSection.js';
import { lazyNamed } from '../utils/lazyNamed.js';

// Lazy: the usage chart pulls in recharts, which the settings form does not need.
const UsageSection = lazyNamed(() => import('./assistant/UsageSection.js'), 'UsageSection');
const SlackAppSection = lazyNamed(
    () => import('./assistant/SlackAppSection.js'),
    'SlackAppSection'
);
const TeamsAppSection = lazyNamed(
    () => import('./assistant/TeamsAppSection.js'),
    'TeamsAppSection'
);

const DEFAULT_MODEL: Record<AssistantProvider, string> = {
    anthropic: 'claude-sonnet-5-5',
    openai: 'gpt-5',
    ollama: 'gpt-oss:20b-cloud',
};

function AssistantForm({ saved }: { saved: IAssistantSettings }) {
    const toast = useToast();
    const save = useSaveAssistantSettings();
    const clear = useClearAssistantKey();
    const test = useTestAssistant();
    const [provider, setProvider] = useState<AssistantProvider>(saved.provider);
    const [model, setModel] = useState(saved.model);
    // Write-only: the API returns only `configured`. Untouched = key left out = stored one kept.
    const [apiKey, setApiKey] = useState('');
    // Blank = no cap.
    const [limit, setLimit] = useState(
        saved.daily_token_limit === null ? '' : String(saved.daily_token_limit)
    );
    const limitNum = limit.trim() === '' ? null : Number(limit);
    const limitOk = limitNum === null || (Number.isInteger(limitNum) && limitNum > 0);

    const providerChanged = provider !== saved.provider;
    // Ollama runs on the install's own daemon (ATLAS_OLLAMA_BASE_URL): no key.
    const keyless = provider === 'ollama';
    const needsKey = !keyless && (!saved.configured || providerChanged);
    const dirty =
        providerChanged ||
        model.trim() !== saved.model ||
        apiKey !== '' ||
        limitNum !== saved.daily_token_limit;
    const valid = model.trim() !== '' && (!needsKey || apiKey.trim() !== '') && limitOk;

    return (
        <Stack
            component="form"
            spacing={1.5}
            onSubmit={(e) => {
                e.preventDefault();
                save.mutate(
                    {
                        provider,
                        model: model.trim(),
                        daily_token_limit: limitNum,
                        ...(apiKey.trim() && !keyless ? { api_key: apiKey.trim() } : {}),
                    },
                    {
                        onSuccess: () => {
                            setApiKey('');
                            toast.show({ message: 'AI Assistant saved' });
                        },
                    }
                );
            }}
        >
            <TextField
                select
                label="Provider"
                value={provider}
                onChange={(e) => {
                    const next = e.target.value as AssistantProvider;
                    setProvider(next);
                    if (model === DEFAULT_MODEL[provider]) setModel(DEFAULT_MODEL[next]);
                }}
            >
                <MenuItem value="anthropic">Anthropic (Claude)</MenuItem>
                <MenuItem value="openai">OpenAI</MenuItem>
                <MenuItem value="ollama">Ollama (local or cloud models, no key)</MenuItem>
            </TextField>
            <TextField
                label="Model"
                required
                value={model}
                onChange={(e) => setModel(e.target.value)}
                helperText={
                    keyless
                        ? 'An Ollama model with tool support, e.g. gpt-oss:20b-cloud or qwen2.5:7b. Cloud models need `ollama signin` on the server.'
                        : 'The model id the provider expects.'
                }
            />
            {!keyless && (
                <TextField
                    label="API key"
                    type="password"
                    autoComplete="new-password"
                    required={needsKey}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    helperText={
                        providerChanged && saved.configured
                            ? 'A new provider needs its own key.'
                            : 'Stored encrypted. It is never shown again.'
                    }
                    slotProps={{
                        htmlInput: {
                            placeholder:
                                saved.configured && !providerChanged
                                    ? 'Stored. Type to replace.'
                                    : '',
                        },
                    }}
                />
            )}
            <TextField
                label="Daily tokens per person"
                type="number"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                error={!limitOk}
                helperText="The most one person may use in 24 hours, input and output together. Leave blank for no cap."
            />
            {save.error && <Alert severity="error">{save.error.message}</Alert>}
            {test.data && (
                <Alert severity={test.data.ok ? 'success' : 'error'}>{test.data.message}</Alert>
            )}
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                <Button
                    type="submit"
                    variant="contained"
                    disabled={!dirty || !valid || save.isPending}
                >
                    Save
                </Button>
                {saved.configured && (
                    <>
                        <Button
                            variant="outlined"
                            disabled={dirty || test.isPending}
                            onClick={() => test.mutate()}
                        >
                            {test.isPending ? 'Testing…' : 'Test'}
                        </Button>
                        <Button
                            color="error"
                            disabled={clear.isPending}
                            onClick={() =>
                                clear.mutate(undefined, {
                                    onSuccess: () =>
                                        toast.show({
                                            message: 'The assistant is off',
                                        }),
                                })
                            }
                        >
                            Turn off
                        </Button>
                        {dirty && (
                            <Typography
                                variant='caption'
                                sx={{
                                    color: 'text.secondary',
                                }}
                                component='p'>
                                Save first to test these settings.
                            </Typography>
                        )}
                    </>
                )}
            </Stack>
        </Stack>
    );
}

/** Admin → AI Assistant: the provider key behind Chat and the Telegram assistant. */
export function AdminAssistant() {
    useSetPageTitle('AI Assistant');
    const user = useCurrentUser();
    const { data } = useAssistantSettings(user?.org_role === 'admin');

    if (user && user.org_role !== 'admin') return <NotFound />;
    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="assistant"
                title="AI Assistant"
                subtitle="One provider key for the whole org. Everyone can then use Chat, message their Telegram notification bot (each person sets theirs up in Settings → Notifications), or DM the Slack or Teams app, to have the assistant act in Atlas with their own permissions. Calls go straight to the provider, not through runners."
            />
            {!user || !data ? (
                <Box sx={{ p: 3, display: 'flex', justifyContent: 'center' }}>
                    <CircularProgress size={32} sx={{ color: COLOR.brand.fg }} />
                </Box>
            ) : (
                <Stack spacing={2}>
                    <SettingsSection>
                        <AssistantForm
                            key={`${data.provider}:${data.model}:${data.configured}`}
                            saved={data}
                        />
                    </SettingsSection>
                    <Suspense fallback={null}>
                        {data.configured && <UsageSection dailyLimit={data.daily_token_limit} />}
                        <SlackAppSection />
                        <TeamsAppSection />
                    </Suspense>
                </Stack>
            )}
        </Box>
    );
}
