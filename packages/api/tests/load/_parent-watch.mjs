// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// Harness-only preload for replica children (`--import`, see
// tests/runner-e2e/_replicas.ts). If the process that spawned this one goes
// away (a SIGKILLed or OOM-killed vitest, a closed background shell), the
// child is re-parented and stops itself with SIGTERM: main.ts drains and
// exits. Nothing ever has to find it by name or port. The harness removes the
// child's temp dir on its exit event; an orphan has nobody to do that, so it
// removes its own (ATLAS_REPLICA_TMP, only an `atlas-replica-*` dir in the
// OS tmpdir) as it exits.
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';

const parent = process.ppid;
const own = process.env.ATLAS_REPLICA_TMP ?? '';
let sent = false;
setInterval(() => {
    if (sent || process.ppid === parent) return;
    sent = true;
    if (own && dirname(own) === tmpdir() && basename(own).startsWith('atlas-replica-')) {
        process.once('exit', () => rmSync(own, { recursive: true, force: true }));
    }
    process.kill(process.pid, 'SIGTERM');
}, 1000).unref();
