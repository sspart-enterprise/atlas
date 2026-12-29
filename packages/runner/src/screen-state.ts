// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { createRequire } from 'node:module';
import type { ITerminalAddon, Terminal as TerminalClass } from '@xterm/headless';
import { SerializeAddon } from '@xterm/addon-serialize';

// The headless xterm mirror a viewer's attach replays (copied from the
// server's `terminal-screen-state.ts`, which the local executor keeps). A serialized
// snapshot never starts mid-escape-sequence and carries no DSR queries the
// browser would answer back into the PTY; `feed` and `whenFlushed` callbacks
// fire FIFO, so a viewer sees each byte exactly once — in its snapshot or live.

// `@xterm/headless` is CommonJS whose `module` field points nowhere: a named
// ESM import throws under plain node/tsx.
const require = createRequire(import.meta.url);
const { Terminal } = require('@xterm/headless') as {
    Terminal: new (options?: ConstructorParameters<typeof TerminalClass>[0]) => TerminalClass;
};

/** Matches the browser pane's scrollback (TerminalXterm.tsx). */
const SCROLLBACK_ROWS = 5_000;

export interface IWindowsPtyInfo {
    backend: 'conpty' | 'winpty';
    buildNumber?: number;
}

export interface IScreenState {
    feed(data: string, onParsed: () => void): void;
    whenFlushed(cb: () => void): void;
    snapshot(): string;
    /** The rows on screen right now, as plain text. */
    visibleText(): string;
    dispose(): void;
}

export function createScreenState(cols: number, rows: number, windowsPty?: IWindowsPtyInfo): IScreenState {
    const term = new Terminal({
        cols,
        rows,
        scrollback: SCROLLBACK_ROWS,
        convertEol: true,
        allowProposedApi: true,
        ...(windowsPty ? { windowsPty } : {}),
    });
    const serialize = new SerializeAddon();
    term.loadAddon(serialize as unknown as ITerminalAddon);
    let disposed = false;
    return {
        feed(data, onParsed) {
            if (!disposed) term.write(data, () => !disposed && onParsed());
        },
        whenFlushed(cb) {
            if (!disposed) term.write('', () => !disposed && cb());
        },
        snapshot() {
            return disposed ? '' : serialize.serialize({ scrollback: SCROLLBACK_ROWS });
        },
        visibleText() {
            if (disposed) return '';
            const buf = term.buffer.active;
            const lines: string[] = [];
            for (let y = buf.viewportY; y < buf.viewportY + rows; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? '');
            return lines.join('\n');
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            term.dispose();
        },
    };
}
