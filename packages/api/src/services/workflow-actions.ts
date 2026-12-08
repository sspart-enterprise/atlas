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
    type IWorkflowNode,
} from '@atlas/shared';
import { environmentSecretsService } from './environment-secrets.js';
import { projectEnvFileService } from './project-env-file.js';
import { mergeSecrets } from './secret-substitution.js';

// The I/O of the HTTP and Extract workflow steps (in-process path). The rules,
// limits and messages (templating, URL encoding, the timeout clamp, the body and
// file caps, response routing, value extraction, the fail summaries) are pure
// and live in `@atlas/shared` workflows/actions.ts so the runner applies the
// same ones. The I/O below is the twin of the runner's `step-exec.ts`
// (`readCappedBody`, `runHttp`, `runExtract`): change both together. A request
// that could not be made is `unavailable`, never `fail` (ADR 0020): no answer
// is not a "no".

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

/** Twin of runner `step-exec.ts` `readCappedBody`: at most `MAX_HTTP_BODY_BYTES`, then the stream is cancelled. */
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

/** Twin of runner `step-exec.ts` `runHttp`. */
export async function runHttpAction(
    spec: NonNullable<IWorkflowNode['http']>,
    vars: Record<string, string>,
    secrets: Record<string, string>,
): Promise<ActionResult> {
    const req = buildHttpRequest(spec, vars, secrets);
    if (req.missing.length > 0) return missingValuesResult(req.missing);
    const timeoutS = httpTimeoutS(spec);
    try {
        const res = await fetch(req.url, {
            method: req.method,
            headers: req.headers,
            ...(req.body !== undefined ? { body: req.body } : {}),
            // A redirect could carry secret headers to another origin: a 3xx is just a non-2xx answer.
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutS * 1000),
        });
        return httpResult(spec, res.status, await readCappedBody(res));
    } catch (err) {
        return httpErrorResult(err, timeoutS);
    }
}

/** Twin of runner `step-exec.ts` `runExtract`. A matched file over `MAX_EXTRACT_FILE_BYTES` is not read: the pattern runs in the API process. */
export async function runExtractAction(spec: NonNullable<IWorkflowNode['extract']>, repoPath: string): Promise<ActionResult> {
    if (!isSafeRepoGlob(spec.file)) return { kind: 'unavailable', reason: 'path leaves the repo' };
    const root = await realpath(repoPath).catch(() => null);
    if (root === null) return { kind: 'unavailable', reason: 'the repo checkout is missing' };
    const files: string[] = [];
    for await (const f of glob(spec.file, { cwd: root, exclude: isSkippedExtractDir })) files.push(f);
    const read = async (f: string): Promise<ExtractFileRead> => {
        // A symlink that points outside the checkout is not part of the repo.
        const real = await realpath(resolve(root, f)).catch(() => null);
        if (real === null || leavesRoot(relative(root, real))) return { skipped: 'unreadable' };
        try {
            if ((await stat(real)).size > MAX_EXTRACT_FILE_BYTES) return { skipped: 'too_large' };
            return { content: await readFile(real, 'utf8') };
        } catch {
            return { skipped: 'unreadable' };
        }
    };
    return extractFromFiles(spec, files, read);
}
