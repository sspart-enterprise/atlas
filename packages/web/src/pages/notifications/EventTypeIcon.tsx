// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { COLOR } from '../../theme/colors.js';

import { SspartIcon } from '@sspart/ui/icon';
import { iconFor } from '../../theme/icons.js';

interface IconMeta {
    icon: string;
    label: string;
    color: string;
    bg: string;
}

const DEFAULT: IconMeta = {
    icon: 'notifications',
    label: 'Notification',
    color: COLOR.text.secondary,
    bg: COLOR.neutral.bg,
};

// Soft fills from the theme so the chips flip with dark mode.
const ok = { color: COLOR.success.fg, bg: COLOR.success.bg };
const bad = { color: COLOR.error.fg, bg: COLOR.error.bg };
const warn = { color: COLOR.warning.fg, bg: COLOR.warning.bg };
const info = { color: COLOR.brand.fg, bg: COLOR.brand.bg };

// One entry per event_type the API produces (grep `event_type:` / `eventType:`
// in packages/api/src/services). `agent_completed` is no longer produced but
// older rows still carry it.
const EVENT_META: Record<string, IconMeta> = {
    workflow_run: { icon: 'workflow', label: 'Workflow', ...info },
    agent_completed: { icon: 'task_alt', label: 'Agent Completed', ...ok },
    agent_completed_no_item: { icon: 'task_alt', label: 'Agent Run Finished', ...ok },
    agent_error: { icon: 'error', label: 'Agent Failed', ...bad },
    agent_error_no_item: { icon: 'error', label: 'Agent Run Failed', ...bad },
    ci_failed: { icon: 'bug_report', label: 'CI Failed', ...bad },
    reminder: { icon: 'alarm', label: 'Reminder', ...warn },
    jira_sync: { icon: 'sync_alt', label: 'Jira', ...info },
    github_sync: { icon: 'sync_alt', label: 'GitHub Issues', ...info },
    gitlab_sync: { icon: 'sync_alt', label: 'GitLab Issues', ...info },
    linear_sync: { icon: 'sync_alt', label: 'Linear', ...info },
    asana_sync: { icon: 'sync_alt', label: 'Asana', ...info },
    azdo_sync: { icon: 'sync_alt', label: 'Azure DevOps', ...info },
    // MCP sendExternalNotification: a message Claude sent on the Owner's behalf (log only).
    mcp_external: { icon: 'send', label: 'Sent by Claude', ...info },
    'terminal.waiting_for_input': { icon: 'terminal', label: 'Terminal Waiting', ...warn },
    reclone_failed: { icon: 'cloud_off', label: 'Pull Failed', ...bad },
    project_delete_failed: { icon: 'delete', label: 'Project Delete Failed', ...bad },
    pr_open_failed: { icon: 'error', label: 'PR Not Opened', ...bad },
};

export function getEventMeta(eventType: string): IconMeta {
    return (EVENT_META[eventType] ?? {
        ...DEFAULT,
        label: eventType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    });
}

interface Props {
    eventType: string;
    size?: number;
}

export function EventTypeIcon({ eventType, size = 28 }: Props) {
    const meta = getEventMeta(eventType);
    return (
        <Box
            sx={{
                width: size,
                height: size,
                borderRadius: '8px',
                bgcolor: meta.bg,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
            }}
        >
            <SspartIcon
                name={iconFor(meta.icon)}
                size={size * 0.6}
                style={{
                    color: meta.color
                }} />
        </Box>
    );
}
