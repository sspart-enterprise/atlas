import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import AddRounded from '@mui/icons-material/AddRounded';
import AttachFileRounded from '@mui/icons-material/AttachFileRounded';
import AssistantRounded from '@mui/icons-material/AssistantRounded';
import BuildRounded from '@mui/icons-material/BuildRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import SendRounded from '@mui/icons-material/SendRounded';
import type { IChatApproval, IChatAttachment, IChatMessage } from '@atlas/shared';
import { ConfirmActionModal } from '../components/ConfirmActionModal.js';
import { HeroEmptyState } from '../components/HeroEmptyState.js';
import { lazyNamed } from '../utils/lazyNamed.js';
import { PageHeader } from '../components/PageHeader.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import {
    attachmentUrl,
    useAssistantSettings,
    useConversation,
    useConversations,
    useCreateConversation,
    useDecideApproval,
    useDeleteConversation,
    useSendChatMessage,
    useUploadChatFile,
} from '../hooks/useChat.js';
import { useToast } from '../hooks/useToast.js';
import { ATLAS_PALETTE } from '../theme/tokens.js';

// Atlas Assistant (ADR 0050): talk to an AI that acts in Atlas with your
// rights. The Telegram thread is the same conversation people have with their
// notification bot, shown here too.

const APPROVAL_LABEL: Record<IChatApproval['status'], string> = {
    pending: 'Waiting for you',
    approved: 'Approved, running',
    rejected: 'Rejected',
    done: 'Done',
    failed: 'Failed',
};

function ApprovalCard({ approval }: { approval: IChatApproval }) {
    const decide = useDecideApproval();
    const toast = useToast();
    const command =
        approval.tool_name === 'run_script' ? String(approval.args['command'] ?? '') : null;
    const act = (decision: 'approve' | 'reject') =>
        decide.mutate(
            { id: approval.id, decision },
            {
                onError: (e: Error) =>
                    toast.show({ message: 'Could not record that', detail: e.message }),
            }
        );
    return (
        <Box
            sx={{
                border: 1,
                borderColor:
                    approval.status === 'pending' ? ATLAS_PALETTE.amber : ATLAS_PALETTE.slate12,
                borderRadius: 2,
                p: 3,
                bgcolor: ATLAS_PALETTE.surfaceRaised,
            }}
        >
            <Stack direction="row" spacing={2} sx={{ alignItems: 'center', mb: 2 }}>
                <Typography variant="subtitle2">
                    {command !== null
                        ? 'Run a script on your runner'
                        : `Allow ${approval.tool_name}`}
                </Typography>
                <Chip size="small" label={APPROVAL_LABEL[approval.status]} />
            </Stack>
            <Box
                component="pre"
                sx={{
                    m: 0,
                    fontFamily: 'monospace',
                    fontSize: 'caption.fontSize',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                }}
            >
                {command ?? JSON.stringify(approval.args, null, 2)}
            </Box>
            {approval.status === 'pending' && (
                <Stack direction="row" spacing={2} sx={{ mt: 2 }}>
                    <Button
                        size="small"
                        variant="contained"
                        disabled={decide.isPending}
                        onClick={() => act('approve')}
                    >
                        Approve
                    </Button>
                    <Button
                        size="small"
                        variant="outlined"
                        disabled={decide.isPending}
                        onClick={() => act('reject')}
                    >
                        Reject
                    </Button>
                </Stack>
            )}
            {approval.result && (
                <Box
                    component="pre"
                    sx={{
                        mt: 2,
                        mb: 0,
                        fontFamily: 'monospace',
                        fontSize: 'caption.fontSize',
                        whiteSpace: 'pre-wrap',
                        maxHeight: 240,
                        overflow: 'auto',
                        color: ATLAS_PALETTE.slate70,
                    }}
                >
                    {approval.result}
                </Box>
            )}
        </Box>
    );
}

// Lazy: the markdown renderer is ~47 KB gz; replies show as plain text for the moment it loads.
const MarkdownBody = lazyNamed(() => import('../components/MarkdownBody.js'), 'MarkdownBody');

const SOURCE_LABEL = { telegram: 'Telegram', slack: 'Slack', teams: 'Teams' } as const;

/** A file on a message: images show inline, anything else is a chip that downloads it. */
function AttachmentView({ file }: { file: IChatAttachment }) {
    const url = attachmentUrl(file.id);
    if (file.mime_type.startsWith('image/')) {
        return (
            <Box component="a" href={url} target="_blank" rel="noreferrer">
                <Box
                    component="img"
                    src={url}
                    alt={file.filename}
                    sx={{ maxWidth: 240, maxHeight: 180, borderRadius: 1, display: 'block' }}
                />
            </Box>
        );
    }
    return (
        <Chip
            size="small"
            variant="outlined"
            icon={<AttachFileRounded sx={{ fontSize: 14 }} />}
            label={file.filename}
            component="a"
            href={url}
            clickable
        />
    );
}

function Bubble({ message }: { message: IChatMessage }) {
    if (message.role === 'tool') return null;
    const mine = message.role === 'user';
    return (
        <Stack spacing={1} sx={{ alignItems: mine ? 'flex-end' : 'flex-start' }}>
            {message.attachments && message.attachments.length > 0 && (
                <Stack
                    direction="row"
                    spacing={1}
                    sx={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}
                >
                    {message.attachments.map((f) => (
                        <AttachmentView key={f.id} file={f} />
                    ))}
                </Stack>
            )}
            {message.content && (
                <Box
                    sx={{
                        maxWidth: '85%',
                        px: 3,
                        py: 2,
                        borderRadius: 2,
                        bgcolor: mine ? ATLAS_PALETTE.slate08 : ATLAS_PALETTE.surfaceRaised,
                        border: mine ? 0 : 1,
                        borderColor: ATLAS_PALETTE.slate12,
                        '& p:first-of-type': { mt: 0 },
                        '& p:last-of-type': { mb: 0 },
                    }}
                >
                    {mine ? (
                        <Typography sx={{ whiteSpace: 'pre-wrap' }}>{message.content}</Typography>
                    ) : (
                        <Suspense
                            fallback={
                                <Typography sx={{ whiteSpace: 'pre-wrap' }}>
                                    {message.content}
                                </Typography>
                            }
                        >
                            <MarkdownBody source={message.content} />
                        </Suspense>
                    )}
                </Box>
            )}
            {message.tool_calls && message.tool_calls.length > 0 && (
                <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
                    {message.tool_calls.map((t) => (
                        <Chip
                            key={t.id}
                            size="small"
                            variant="outlined"
                            icon={<BuildRounded sx={{ fontSize: 14 }} />}
                            label={t.name}
                        />
                    ))}
                </Stack>
            )}
        </Stack>
    );
}

function Thread({ id }: { id: string }) {
    const [waiting, setWaiting] = useState(false);
    const { data, streaming, isLoading } = useConversation(id, waiting);
    const sendMessage = useSendChatMessage();
    const upload = useUploadChatFile();
    const toast = useToast();
    const [text, setText] = useState('');
    const [files, setFiles] = useState<IChatAttachment[]>([]);
    const picker = useRef<HTMLInputElement>(null);
    const attach = (list: FileList | File[]) => {
        for (const file of Array.from(list)) {
            upload.mutate(
                { id, file },
                {
                    onSuccess: (a) => setFiles((f) => [...f, a]),
                    onError: (e: Error) =>
                        toast.show({ message: `Could not attach ${file.name}`, detail: e.message }),
                }
            );
        }
    };
    const end = useRef<HTMLDivElement>(null);
    const last = data?.messages.at(-1);
    // An assistant message that calls tools is mid-turn; the reply is the one without calls.
    const turnDone = last?.role === 'assistant' && !last.tool_calls?.length;

    // The turn is over once an assistant message lands after ours.
    useEffect(() => {
        if (turnDone) setWaiting(false);
    }, [turnDone, data?.messages.length]);
    useEffect(() => {
        end.current?.scrollIntoView?.({ block: 'end' });
    }, [data?.messages.length, data?.approvals.length, streaming]);

    const submit = () => {
        const content = text.trim() || (files.length ? 'See the attached file.' : '');
        if (!content || waiting || upload.isPending) return;
        setWaiting(true);
        sendMessage.mutate(
            { id, content, attachmentIds: files.map((f) => f.id) },
            {
                onSuccess: () => {
                    setText('');
                    setFiles([]);
                },
                onError: () => setWaiting(false),
            }
        );
    };

    if (isLoading || !data) {
        return (
            <Box sx={{ p: 6, display: 'flex', justifyContent: 'center' }}>
                <CircularProgress size={28} sx={{ color: ATLAS_PALETTE.green }} />
            </Box>
        );
    }
    // Approvals sit after the message that asked for them.
    const items: Array<{ at: string; node: ReactNode }> = [
        ...data.messages.map((m) => ({
            at: m.created_at,
            node: <Bubble key={`m${m.id}`} message={m} />,
        })),
        ...data.approvals.map((a) => ({
            at: a.created_at,
            node: <ApprovalCard key={`a${a.id}`} approval={a} />,
        })),
    ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

    return (
        <Stack sx={{ height: '100%', minHeight: 0 }}>
            <Stack spacing={3} sx={{ flex: 1, overflowY: 'auto', p: { xs: 2, md: 4 } }}>
                {data.messages.length === 0 && (
                    <Typography
                        sx={{
                            color: 'text.secondary',
                        }}
                    >
                        Ask for something in Atlas: “Create a task in Billing to fix the invoice
                        rounding bug and run the Bugfix workflow on it”, “What is queued?”, “Remind
                        me tomorrow at 9 to review PRs”, “Run the tests in Billing”.
                    </Typography>
                )}
                {items.map((i) => i.node)}
                {streaming && (
                    <Bubble
                        message={{
                            id: -1,
                            conversation_id: id,
                            role: 'assistant',
                            content: streaming,
                            tool_calls: null,
                            tool_name: null,
                            created_at: '',
                        }}
                    />
                )}
                {waiting && !streaming && (
                    <CircularProgress
                        size={18}
                        sx={{ color: ATLAS_PALETTE.green }}
                        aria-label="Assistant is thinking"
                    />
                )}
                <div ref={end} />
            </Stack>
            {sendMessage.error && <Alert severity="error">{sendMessage.error.message}</Alert>}
            {files.length > 0 && (
                <Stack
                    direction="row"
                    spacing={1}
                    sx={{ px: { xs: 2, md: 3 }, pt: 2, flexWrap: 'wrap' }}
                >
                    {files.map((f) => (
                        <Chip
                            key={f.id}
                            size="small"
                            icon={<AttachFileRounded sx={{ fontSize: 14 }} />}
                            label={f.filename}
                            onDelete={() => setFiles((all) => all.filter((x) => x.id !== f.id))}
                        />
                    ))}
                </Stack>
            )}
            <Stack
                direction="row"
                spacing={2}
                sx={{
                    p: { xs: 2, md: 3 },
                    borderTop: 1,
                    borderColor: ATLAS_PALETTE.slate12,
                    alignItems: 'flex-end',
                }}
            >
                <input
                    ref={picker}
                    type="file"
                    hidden
                    multiple
                    accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,text/*,.md,.log,.csv,.json,.yaml,.yml,.ts,.tsx,.js,.py,.go,.java,.sql,.diff,.patch"
                    aria-label="Attach files"
                    onChange={(e) => {
                        if (e.target.files) attach(e.target.files);
                        e.target.value = '';
                    }}
                />
                <Tooltip title="Attach an image or file (up to 10 MB)">
                    <IconButton
                        aria-label="Attach"
                        onClick={() => picker.current?.click()}
                        disabled={waiting}
                    >
                        {upload.isPending ? <CircularProgress size={18} /> : <AttachFileRounded />}
                    </IconButton>
                </Tooltip>
                <TextField
                    fullWidth
                    multiline
                    maxRows={8}
                    placeholder="Message the Atlas Assistant"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onPaste={(e) => {
                        const pasted = Array.from(e.clipboardData.files);
                        if (pasted.length) {
                            e.preventDefault();
                            attach(pasted);
                        }
                    }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            submit();
                        }
                    }}
                    slotProps={{ htmlInput: { 'aria-label': 'Message' } }}
                />
                <IconButton
                    aria-label="Send"
                    onClick={submit}
                    disabled={(!text.trim() && !files.length) || waiting || upload.isPending}
                >
                    <SendRounded />
                </IconButton>
            </Stack>
        </Stack>
    );
}

export function Chat() {
    useSetPageTitle('Chat');
    const user = useCurrentUser();
    const toast = useToast();
    const { data: settings } = useAssistantSettings();
    const { data: conversations = [], isLoading } = useConversations();
    const create = useCreateConversation();
    const remove = useDeleteConversation();
    const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null);
    // `?c=` opens one chat (a scheduled request's notification links to its reply).
    const [params] = useSearchParams();
    const [selected, setSelected] = useState<string | null>(params.get('c'));
    const active = selected ?? conversations[0]?.id ?? null;

    // A chat keeps its "New chat" title until its first message: reopen that one
    // instead of piling up empty chats.
    const untouched = conversations.find((c) => c.source === 'web' && c.title === 'New chat');
    const newChat = () =>
        untouched
            ? setSelected(untouched.id)
            : create.mutate(undefined, {
                  onSuccess: (c) => setSelected(c.id),
                  onError: (e: Error) =>
                      toast.show({ message: 'Could not start a chat', detail: e.message }),
              });

    return (
        <Box sx={{ px: { xs: 3, md: 8 }, py: 4 }}>
            <PageHeader
                icon="assistant"
                title="Chat"
                subtitle="Ask the Atlas Assistant to do things in Atlas for you, with images and files too. It also answers in Telegram (your notification bot), and in Slack or Teams when your org has added the Atlas app."
                hideActionsOnMobile
                actions={
                    <Button
                        variant="contained"
                        startIcon={<AddRounded sx={{ fontSize: 16 }} />}
                        onClick={newChat}
                        disabled={!settings?.configured}
                    >
                        New chat
                    </Button>
                }
            />
            {settings && !settings.configured ? (
                <HeroEmptyState
                    icon={<AssistantRounded sx={{ fontSize: 30, color: ATLAS_PALETTE.slate60 }} />}
                    title="The assistant is not set up yet"
                    description={
                        user?.org_role === 'admin'
                            ? 'Add an Anthropic or OpenAI API key to turn it on.'
                            : 'An org admin has to add an AI provider key first.'
                    }
                    {...(user?.org_role === 'admin'
                        ? {
                              primaryAction: (
                                  <Button
                                      variant="contained"
                                      component={RouterLink}
                                      to="/admin/assistant"
                                  >
                                      Set up the assistant
                                  </Button>
                              ),
                          }
                        : {})}
                />
            ) : !isLoading && conversations.length === 0 ? (
                <HeroEmptyState
                    icon={<AssistantRounded sx={{ fontSize: 30, color: ATLAS_PALETTE.slate60 }} />}
                    title="No chats yet"
                    description="Start one and tell the assistant what you need."
                    primaryAction={
                        <Button variant="contained" onClick={newChat}>
                            New chat
                        </Button>
                    }
                />
            ) : (
                <Box
                    sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', md: '260px 1fr' },
                        gap: 4,
                        height: { md: 'calc(100vh - 220px)' },
                        minHeight: 420,
                    }}
                >
                    <List
                        dense
                        sx={{ overflowY: 'auto', maxHeight: { xs: 160, md: 'none' } }}
                        aria-label="Chats"
                    >
                        {conversations.map((c) => (
                            <ListItemButton
                                key={c.id}
                                selected={c.id === active}
                                onClick={() => setSelected(c.id)}
                                sx={{ borderRadius: 1 }}
                            >
                                <ListItemText
                                    primary={c.title}
                                    secondary={
                                        c.source === 'web'
                                            ? new Date(c.updated_at).toLocaleDateString()
                                            : SOURCE_LABEL[c.source]
                                    }
                                    slotProps={{ primary: { noWrap: true } }}
                                />
                                {c.source === 'web' && (
                                    <Tooltip title="Delete chat">
                                        <IconButton
                                            size="small"
                                            aria-label={`Delete ${c.title}`}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setDeleting({ id: c.id, title: c.title });
                                            }}
                                        >
                                            <DeleteOutlineRounded fontSize="small" />
                                        </IconButton>
                                    </Tooltip>
                                )}
                            </ListItemButton>
                        ))}
                    </List>
                    <Box
                        sx={{
                            border: 1,
                            borderColor: ATLAS_PALETTE.slate12,
                            borderRadius: 2,
                            minHeight: 0,
                            display: 'flex',
                            flexDirection: 'column',
                        }}
                    >
                        {active && <Thread key={active} id={active} />}
                    </Box>
                    <ConfirmActionModal
                        open={deleting !== null}
                        title="Delete this chat?"
                        body={`"${deleting?.title ?? ''}" and its messages are deleted. This can't be undone.`}
                        confirmLabel="Delete chat"
                        tone="destructive"
                        busy={remove.isPending}
                        onCancel={() => setDeleting(null)}
                        onConfirm={() => {
                            const id = deleting?.id;
                            setDeleting(null);
                            if (id)
                                remove.mutate(id, {
                                    onSuccess: () => id === active && setSelected(null),
                                    onError: (err: Error) =>
                                        toast.show({
                                            message: "Couldn't delete the chat",
                                            detail: err.message,
                                        }),
                                });
                        }}
                    />
                </Box>
            )}
        </Box>
    );
}
