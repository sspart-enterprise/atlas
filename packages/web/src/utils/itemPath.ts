import type { IssueType } from '@atlas/shared';

export function itemPath(type: IssueType, id: string): string {
    return type === 'task' ? `/tasks/${id}` : `/sub-tasks/${id}`;
}

// A run whose agent was deleted keeps its row (agent_id comes back ''), so it
// still needs a route segment; AgentRunDetail skips the agent fetch for it.
export const DELETED_AGENT_SEGMENT = '-';

export function agentRunPath(agentId: string, runId: string): string {
    return `/agents/${agentId || DELETED_AGENT_SEGMENT}/runs/${runId}`;
}
