import { glob, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { buildHttpRequest, extractValue, interpretHttpResponse, isSafeRepoGlob, type ActionResult, type IStepExecPayload, type IWorkflowExtract, type IWorkflowHttp } from '@atlas/shared';
import { redact } from './command.js';
import { maskEnvValues } from './env-file.js';
import { checkoutLayout } from './layout.js';

// `step.exec`: the I/O of an HTTP or Extract step on the runner's own network
// and checkout. The rules are the shared pure functions; the I/O safety rules
// mirror the server's `services/workflow-actions.ts` (manual redirects, the
// 30 s default timeout, the 1 MiB file cap, realpath containment).

const DEFAULT_TIMEOUT_S = 30;
const MAX_EXTRACT_FILE_BYTES = 1_048_576;
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

async function runHttp(spec: IWorkflowHttp, vars: Record<string, string>, secrets: Record<string, string>): Promise<ActionResult> {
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
            // A redirect could carry secret headers to another origin.
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutS * 1000),
        });
        status = res.status;
        text = await res.text();
    } catch (err) {
        // Only the error's kind: a URL (and so a secret in it) is never echoed.
        const e = err as { name?: string; cause?: { code?: string } };
        if (e.name === 'TimeoutError') return { kind: 'unavailable', reason: `the request timed out after ${timeoutS}s` };
        return { kind: 'unavailable', reason: `the request could not be made (${e.cause?.code ?? e.name ?? 'error'})` };
    }
    return { ...interpretHttpResponse(spec, status, text), summary: `${req.method} ${spec.url} returned ${status}` };
}

async function runExtract(spec: IWorkflowExtract, repoPath: string): Promise<ActionResult> {
    if (!isSafeRepoGlob(spec.file)) return { kind: 'unavailable', reason: 'path leaves the repo' };
    const root = await realpath(repoPath);
    const files: string[] = [];
    for await (const f of glob(spec.file, { cwd: root, exclude: (name: unknown) => SKIPPED_DIRS.has(typeof name === 'string' ? name : ((name as { name?: string }).name ?? '')) })) files.push(f);
    files.sort();
    for (const f of files) {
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

/** The step's result with every secret it was sent, and every env-file value, masked; the server masks again with its full set. */
function masked(result: ActionResult, secrets: string[]): ActionResult {
    const hide = (text: string) => maskEnvValues(redact(text, secrets));
    if (result.kind === 'unavailable') return { kind: 'unavailable', reason: hide(result.reason) };
    return { kind: result.kind, vars: Object.fromEntries(Object.entries(result.vars).map(([k, v]) => [k, hide(v)])), summary: hide(result.summary) };
}

export async function runStepExec(workspace: string, payload: IStepExecPayload): Promise<ActionResult> {
    const { action } = payload;
    if (action.kind === 'http') return masked(await runHttp(action.spec, action.vars, action.secrets), Object.values(action.secrets));
    const cwd = checkoutLayout(workspace, payload).paths[payload.repo_id];
    const root = cwd ? await realpath(cwd).catch(() => null) : null;
    if (root === null) return { kind: 'unavailable', reason: 'the checkout is not on this runner' };
    return masked(await runExtract(action.spec, root), []);
}
