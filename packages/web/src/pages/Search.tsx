// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import Box from '@mui/material/Box';
import type { IAgent } from '@atlas/shared';
import { SearchTextInput } from '../components/index.js';
import { useAgentsWithPrompts } from '../hooks/useAgents.js';
import { useProjects } from '../hooks/useProjects.js';
import { useProjectLabels } from '../hooks/useProjectLabels.js';
import { useCurrentUser } from '../hooks/useAuth.js';
import { useSearch, useTranscriptSearch, useDebouncedValue } from '../hooks/useSearch.js';
import { COLOR } from '../theme/colors.js';
import { SearchModeToggle, type SearchMode } from './search/SearchModeToggle.js';
import { SearchFilterBuilder } from './search/SearchFilterBuilder.js';
import { SearchQueryInput } from './search/SearchQueryInput.js';
import { SearchResults, type SortKey } from './search/SearchResults.js';
import { SearchEmptyState } from './search/SearchEmptyState.js';
import {
    parseQuery,
    groupByType,
    EMPTY_FILTERS,
    filtersToServerArgs,
    filtersToTranscriptArgs,
    transcriptRowToHit,
    serverRowToHit,
    promptHits,
    type FilterState,
    type SearchHit,
} from './search/searchViewModel.js';
import { useSetPageTitle } from '../components/shell/index.js';
import { PageHeader } from '../components/PageHeader.js';
import { SspartAlert } from '@sspart/ui/feedback';

// P14 — the page now sources hits from `GET /api/search` (Postgres FTS +
// filter pushdown) instead of building a client-side corpus from every
// task/sub-task. Filter chips translate into query-
// string flags; the text input is debounced so we don't fire a request
// per keystroke. Prompts live on the agents table (not items.search_tsv)
// so they're still filtered client-side and mixed into the result set.
export function Search() {
    useSetPageTitle('Search');
    const navigate = useNavigate();
    const [urlParams, setUrlParams] = useSearchParams();
    const { data: agents = [] } = useAgentsWithPrompts();
    const { data: projects = [] } = useProjects();
    const currentUser = useCurrentUser();
    // Task 2 — label suggestions for the Labels filter chip; the Search
    // surface always wants workspace-wide suggestions, so opt in explicitly
    // (otherwise the hook stays disabled while `projectId` is undefined).
    const { data: projectLabels } = useProjectLabels(undefined, { workspace: true });

    const initialQ = urlParams.get('q') ?? '';
    const [mode, setMode] = useState<SearchMode>('filters');
    const [filters, setFilters] = useState<FilterState>({ ...EMPTY_FILTERS, text: initialQ });
    const [queryStr, setQueryStr] = useState('');
    const [committedQuery, setCommittedQuery] = useState('');
    const [sort, setSort] = useState<SortKey>('updated_desc');

    const ownerName = currentUser?.display_name ?? '';

    // Debounce `?q=…` URL sync so deep links work and reload preserves the query.
    const urlSyncTimer = useRef<number | null>(null);
    useEffect(() => {
        if (urlSyncTimer.current) window.clearTimeout(urlSyncTimer.current);
        urlSyncTimer.current = window.setTimeout(() => {
            const next = new URLSearchParams(urlParams);
            if (filters.text) next.set('q', filters.text);
            else next.delete('q');
            if (next.toString() !== urlParams.toString()) setUrlParams(next, { replace: true });
        }, 250);
        return () => {
            if (urlSyncTimer.current) window.clearTimeout(urlSyncTimer.current);
        };
        // urlParams intentionally omitted — we only react to filters.text and
        // serialize one direction. Adding it loops with setUrlParams.
    }, [filters.text]);

    const agentsById = useMemo(() => {
        const m = new Map<string, IAgent>();
        for (const w of agents) m.set(w.id, w);
        return m;
    }, [agents]);

    const projectNameById = useMemo(() => {
        const m = new Map<string, string>();
        for (const p of projects) m.set(p.id, p.name);
        return m;
    }, [projects]);

    const queryParse = useMemo(
        () => parseQuery(committedQuery, { projects, agents, ownerName }),
        [committedQuery, projects, agents, ownerName]
    );

    const activeFilters: FilterState =
        mode === 'filters' ? filters : queryParse.ok ? queryParse.filters : EMPTY_FILTERS;

    // Debounce the *filter values* that feed the server hook so a user
    // typing in the text input doesn't fire one /api/search per keystroke.
    // 250ms matches the URL-sync debounce above and keeps the page feeling
    // live without flooding the server.
    const debouncedFilters = useDebouncedValue(activeFilters, 250);

    const serverArgs = useMemo(() => filtersToServerArgs(debouncedFilters), [debouncedFilters]);
    const { data: serverRows, isFetching, isError } = useSearch(serverArgs);

    const transcriptArgs = useMemo(() => filtersToTranscriptArgs(debouncedFilters), [debouncedFilters]);
    const { data: transcriptRows, isFetching: isFetchingTranscripts, isError: transcriptsFailed } = useTranscriptSearch(transcriptArgs);

    const results: SearchHit[] = useMemo(() => {
        const itemHits = serverRows.map(serverRowToHit);
        // Prompts aren't in the items FTS — combine the local prompt hits
        // (filtered the same way) so the UI keeps showing them.
        const prompts = promptHits(agents, debouncedFilters);
        const types = debouncedFilters.types;
        return [...itemHits, ...prompts, ...transcriptRows.map(transcriptRowToHit)].filter(
            (h) => types.length === 0 || types.includes(h.type)
        );
    }, [serverRows, transcriptRows, agents, debouncedFilters]);

    const grouped = useMemo(() => groupByType(results), [results]);
    const typesPresent = useMemo(() => Array.from(grouped.keys()).length, [grouped]);

    function dropStatus() {
        if (mode === 'filters') setFilters({ ...filters, status: 'any' });
        else {
            const next = committedQuery
                .replace(/\s*AND\s+status\s*=\s*"[^"]*"/i, '')
                .replace(/^\s*status\s*=\s*"[^"]*"\s*(AND\s+)?/i, '');
            setQueryStr(next);
            setCommittedQuery(next);
        }
    }

    function dropProject() {
        if (mode === 'filters') setFilters({ ...filters, projectIds: [] });
        else {
            const next = committedQuery
                .replace(/\s*AND\s+project\s*=\s*[^\s]+/i, '')
                .replace(/^\s*project\s*=\s*[^\s]+\s*(AND\s+)?/i, '');
            setQueryStr(next);
            setCommittedQuery(next);
        }
    }

    function createTask() {
        const params = new URLSearchParams();
        const title = mode === 'filters' ? filters.text.trim() : '';
        if (title) params.set('title', title);
        const [onlyProject, ...rest] = activeFilters.projectIds;
        if (onlyProject && rest.length === 0) params.set('project', onlyProject);
        const qs = params.toString();
        navigate(qs ? `/tasks/new?${qs}` : '/tasks/new');
    }

    return (
        <Box sx={{ px: { xs: 1.5, md: 4 }, py: 2 }}>
            <PageHeader
                icon="search"
                title="Search"
                subtitle={
                    <>
                        Across{' '}
                        <Box component="b" sx={{ fontWeight: 600, color: COLOR.text.primary }}>
                            tasks
                        </Box>
                        ,{' '}
                        <Box component="b" sx={{ fontWeight: 600, color: COLOR.text.primary }}>
                            sub-tasks
                        </Box>
                        ,{' '}
                        <Box component="b" sx={{ fontWeight: 600, color: COLOR.text.primary }}>
                            prompts
                        </Box>
                        , and{' '}
                        <Box component="b" sx={{ fontWeight: 600, color: COLOR.text.primary }}>
                            conversation history
                        </Box>
                        .
                        {isFetching || isFetchingTranscripts ? (
                            <Box
                                component="span"
                                sx={{ ml: 0.5, fontSize: 12, color: COLOR.text.secondary }}
                            >
                                · searching…
                            </Box>
                        ) : null}
                    </>
                }
                actions={<SearchModeToggle mode={mode} onChange={setMode} />}
            />

            {/* Filters mode only: Query mode searches what its own query says (bare words are text),
                so this box would take typing that changes nothing. */}
            {mode === 'filters' && (
                <Box sx={{ mb: 2 }}>
                    <SearchTextInput
                        value={filters.text}
                        onChange={(next) => setFilters((prev) => ({ ...prev, text: next }))}
                        label="Search titles, descriptions, IDs and transcripts…"
                    />
                </Box>
            )}

            {mode === 'filters' ? (
                <SearchFilterBuilder
                    filters={filters}
                    setFilters={setFilters}
                    projects={projects}
                    resultCount={results.length}
                    resultTypeCount={typesPresent}
                    availableLabels={projectLabels?.labels ?? []}
                />
            ) : (
                <SearchQueryInput
                    query={queryStr}
                    setQuery={(q) => {
                        setQueryStr(q);
                        setCommittedQuery(q);
                    }}
                    projects={projects}
                    agents={agents}
                    ownerName={ownerName}
                    onSubmit={() => setCommittedQuery(queryStr)}
                    resultCount={results.length}
                    resultTypeCount={typesPresent}
                />
            )}

            {isError || transcriptsFailed ? (
                <Box
                    sx={{
                        mb: 1
                    }}>
                    <SspartAlert tone="error">Search failed, so some matches may be missing. Try again.
                                        </SspartAlert>
                </Box>
            ) : null}

            {results.length === 0 ? (
                <SearchEmptyState
                    filters={activeFilters}
                    queryText={mode === 'query' ? committedQuery : null}
                    onDropStatus={dropStatus}
                    onDropProject={dropProject}
                    onCreateTask={createTask}
                />
            ) : (
                <SearchResults
                    hits={results}
                    agentsById={agentsById}
                    projectNameById={projectNameById}
                    highlightText={activeFilters.text}
                    sort={sort}
                    onSortChange={setSort}
                />
            )}
        </Box>
    );
}
