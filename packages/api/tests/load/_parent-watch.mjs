// Harness-only preload for replica children (`--import`, see
// tests/runner-e2e/_replicas.ts). If the process that spawned this one goes
// away (a SIGKILLed or OOM-killed vitest, a closed background shell), the
// child is re-parented and stops itself with SIGTERM: main.ts drains and
// exits. Nothing ever has to find it by name or port.
const parent = process.ppid;
let sent = false;
setInterval(() => {
    if (sent || process.ppid === parent) return;
    sent = true;
    process.kill(process.pid, 'SIGTERM');
}, 1000).unref();
