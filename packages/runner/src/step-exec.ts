import { glob, readFile, realpath, stat } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import {
    buildHttpRequest,
    extractFromFiles,
    httpErrorResult,
    httpResult,
    httpTimeoutS,
    isSafeRepoGlob,
    isSkippedExtractDir,
    leavesRoot,
    MAX_EXTRACT_FILE_BYTES,
    MAX_HTTP_BODY_BYTES,
    missingValuesResult,
    type ActionResult,
    type ExtractFileRead,
    type IStepExecPayload,
    type IWorkflowExtract,
    type IWorkflowHttp,
} from '@atlas/shared';
import { redact } from './command.js';
import { maskEnvValues } from './env-file.js';
import { checkoutLayout } from './layout.js';

// `step.exec`: the I/O of an HTTP or Extract step on the runner's own network
// and checkout. The rules, limits and messages are the shared pure functions
// (`@atlas/shared` workflows/actions.ts). The I/O below is the twin of the
// server's api `services/workflow-actions.ts` (`readCappedBody`, `runHttpAction`,
// `runExtractAction`): change both together. The runner cannot import the api.

/** Twin of api `services/workflow-actions.ts` `readCappedBody`: at most `MAX_HTTP_BODY_BYTES`, then the stream is cancelled. */
async function readCappedBody(res: Response): Promise<{ text: string; truncated: boolean }> {
    if (!res.body) return { text: '', truncated: false };
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const room = MAX_HTTP_BODY_BYTES - size;
        if (value.byteLength > room) {
            chunks.push(value.subarray(0, room));
            size += room;
            truncated = true;
            try {
                await reader.cancel();
            } catch {
                // The body was cut short on purpose; a failed cancel changes nothing.
            }
            break;
        }
        chunks.push(value);
        size += value.byteLength;
    }
    return { text: Buffer.concat(chunks, size).toString('utf8'), truncated };
}

/** Twin of api `runHttpAction`. */
async function runHttp(spec: IWorkflowHttp, vars: Record<string, string>, secrets: Record<string, string>, signal?: AbortSignal): Promise<ActionResult> {
    const req = buildHttpRequest(spec, vars, secrets);
    if (req.missing.length > 0) return missingValuesResult(req.missing);
    const timeoutS = httpTimeoutS(spec);
    try {
        const timeout = AbortSignal.timeout(timeoutS * 1000);
        const res = await fetch(req.url, {
            method: req.method,
            headers: req.headers,
            ...(req.body !== undefined ? { body: req.body } : {}),
            // A redirect could carry secret headers to another origin.
            redirect: 'manual',
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        return httpResult(spec, res.status, await readCappedBody(res));
    } catch (err) {
        return httpErrorResult(err, timeoutS);
    }
}

/** Twin of api `runExtractAction`. */
async function runExtract(spec: IWorkflowExtract, root: string, signal?: AbortSignal): Promise<ActionResult> {
    if (!isSafeRepoGlob(spec.file)) return { kind: 'unavailable', reason: 'path leaves the repo' };
    const files: string[] = [];
    for await (const f of glob(spec.file, { cwd: root, exclude: isSkippedExtractDir })) {
        if (signal?.aborted) return { kind: 'unavailable', reason: 'the step was stopped' };
        files.push(f);
    }
    const read = async (f: string): Promise<ExtractFileRead> => {
        // A symlink that points outside the checkout is not part of the repo.
        const real = await realpath(resolve(root, f)).catch(() => null);
        if (real === null || leavesRoot(relative(root, real))) return { skipped: 'unreadable' };
        try {
            if ((await stat(real)).size > MAX_EXTRACT_FILE_BYTES) return { skipped: 'too_large' };
            return { content: await readFile(real, { encoding: 'utf8', ...(signal ? { signal } : {}) }) };
        } catch {
            return { skipped: 'unreadable' };
        }
    };
    return extractFromFiles(spec, files, read, () => signal?.aborted === true);
}

/** The step's result with every secret it was sent, and every env-file value, masked; the server masks again with its full set. */
function masked(result: ActionResult, secrets: string[]): ActionResult {
    const hide = (text: string) => maskEnvValues(redact(text, secrets));
    if (result.kind === 'unavailable') return { kind: 'unavailable', reason: hide(result.reason) };
    return { kind: result.kind, vars: Object.fromEntries(Object.entries(result.vars).map(([k, v]) => [k, hide(v)])), summary: hide(result.summary) };
}

/** `signal` is the job's: a `job.cancel` aborts the request or stops the file scan. */
export async function runStepExec(workspace: string, payload: IStepExecPayload, signal?: AbortSignal): Promise<ActionResult> {
    const { action } = payload;
    if (action.kind === 'http') return masked(await runHttp(action.spec, action.vars, action.secrets, signal), Object.values(action.secrets));
    const cwd = checkoutLayout(workspace, payload).paths[payload.repo_id];
    const root = cwd ? await realpath(cwd).catch(() => null) : null;
    if (root === null) return { kind: 'unavailable', reason: 'the checkout is not on this runner' };
    return masked(await runExtract(action.spec, root, signal), []);
}
