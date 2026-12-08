import { glob, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { buildHttpRequest, extractValue, interpretHttpResponse, isSafeRepoGlob, type ActionResult, type IWorkflowNode } from '@atlas/shared';
import { environmentSecretsService } from './environment-secrets.js';
import { projectEnvFileService } from './project-env-file.js';
import { mergeSecrets } from './secret-substitution.js';

// The I/O of the HTTP and Extract workflow steps (in-process path). The rules
// (templating, response routing, value extraction) are pure and live in
// `@atlas/shared` so the runner applies the same ones; this file only fetches
// and reads. A request that could not be made is `unavailable`, never `fail`
// (ADR 0020): no answer is not a "no".

const DEFAULT_TIMEOUT_S = 30;
/** A matched file larger than this is not read: the pattern runs in the API process. */
const MAX_EXTRACT_FILE_BYTES = 1_048_576;
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

/** Org and project secrets by name (project wins), for `{{secret:NAME}}`. Names nobody defined are left out. */
export async function resolveSecrets(projectId: string, names: string[]): Promise<Record<string, string>> {
    if (names.length === 0) return {};
    const merged = mergeSecrets(
        await environmentSecretsService.decryptAll(),
        new Map((await projectEnvFileService.dbList(projectId)).map((v) => [v.key, v.value])),
    );
    const out: Record<string, string> = {};
    for (const n of names) if (merged.has(n)) out[n] = merged.get(n) as string;
    return out;
}

export async function runHttpAction(
    spec: NonNullable<IWorkflowNode['http']>,
    vars: Record<string, string>,
    secrets: Record<string, string>,
): Promise<ActionResult> {
    const req = buildHttpRequest(spec, vars, secrets);
    if (req.missing.length > 0) return { kind: 'unavailable', reason: `no value for ${req.missing.map((m) => `\`${m}\``).join(', ')}` };
    const timeoutS = spec.timeout_s ?? DEFAULT_TIMEOUT_S;
    let status: number;
    let text: string;
    try {
        const res = await fetch(req.url, {
            method: req.method,
            headers: req.headers,
            ...(req.body !== undefined ? { body: req.body } : {}),
            // A redirect could carry secret headers to another origin: a 3xx is just a non-2xx answer.
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutS * 1000),
        });
        status = res.status;
        text = await res.text();
    } catch (err) {
        // Only the error's kind is reported: a URL (and so a secret in it) is never echoed.
        const e = err as { name?: string; cause?: { code?: string } };
        if (e.name === 'TimeoutError') return { kind: 'unavailable', reason: `the request timed out after ${timeoutS}s` };
        return { kind: 'unavailable', reason: `the request could not be made (${e.cause?.code ?? e.name ?? 'error'})` };
    }
    const r = interpretHttpResponse(spec, status, text);
    return { ...r, summary: `${req.method} ${spec.url} returned ${status}` };
}

export async function runExtractAction(spec: NonNullable<IWorkflowNode['extract']>, repoPath: string): Promise<ActionResult> {
    if (!isSafeRepoGlob(spec.file)) return { kind: 'unavailable', reason: 'path leaves the repo' };
    const root = await realpath(repoPath).catch(() => null);
    if (root === null) return { kind: 'unavailable', reason: 'the repo checkout is missing' };
    const files: string[] = [];
    for await (const f of glob(spec.file, { cwd: root, exclude: (name: unknown) => SKIPPED_DIRS.has(typeof name === 'string' ? name : ((name as { name?: string }).name ?? '')) })) files.push(f);
    files.sort();
    for (const f of files) {
        // A symlink that points outside the checkout is not part of the repo.
        const real = await realpath(resolve(root, f)).catch(() => null);
        if (real === null) continue;
        const rel = relative(root, real);
        if (rel.startsWith('..') || isAbsolute(rel)) continue;
        const size = await stat(real).then((st) => st.size).catch(() => null);
        if (size === null || size > MAX_EXTRACT_FILE_BYTES) continue;
        const content = await readFile(real, 'utf8').catch(() => null);
        if (content === null) continue;
        const value = extractValue(content, spec.mode, spec.pattern);
        if (value !== null) return { kind: 'pass', vars: { [spec.var]: value }, summary: `${spec.var} = ${value} (from ${f})` };
    }
    const where = files.length === 0 ? `no file matches ${spec.file}` : `no ${spec.mode} match for ${spec.pattern} in ${files.length} file(s)`;
    return { kind: 'fail', vars: {}, summary: where };
}
