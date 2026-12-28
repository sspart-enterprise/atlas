import type { Logger } from '../http/app.js';

// The app logger for services that run outside a request (ticks, the
// workflow engine). `buildApp` installs it; before that (boot steps, scripts)
// warnings go to stderr.
let log: Pick<Logger, 'warn' | 'error'> = {
    warn: (...args: unknown[]) => console.warn(...args),
    error: (...args: unknown[]) => console.error(...args),
} as Pick<Logger, 'warn' | 'error'>;

export function setAppLog(logger: Logger): void {
    log = logger;
}

export function appLog(): Pick<Logger, 'warn' | 'error'> {
    return log;
}
