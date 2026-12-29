// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { copilotFinalReport } from './copilot-report.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OUTPUT = `working\n[stderr] Resume     copilot --resume=${ID}`;
const done = (summary: unknown) => JSON.stringify({ type: 'session.task_complete', data: { summary } });

describe('copilotFinalReport', () => {
    it('returns the last task_complete summary of the session the output names', () => {
        const seen: string[] = [];
        const log = (id: string) => {
            seen.push(id);
            return ['{"type":"assistant.message"}', done('first'), done('```atlas-outcome\noutcome: done\n```'), ''].join('\n');
        };
        expect(copilotFinalReport(OUTPUT, log)).toBe('```atlas-outcome\noutcome: done\n```');
        expect(seen).toEqual([ID]);
    });

    it('is null with no session id, no log, no summary, a broken line, or a summary already printed', () => {
        expect(copilotFinalReport('working', () => done('x'))).toBeNull();
        expect(
            copilotFinalReport(OUTPUT, () => {
                throw new Error('ENOENT');
            }),
        ).toBeNull();
        expect(copilotFinalReport(OUTPUT, () => '{"type":"assistant.message"}')).toBeNull();
        expect(copilotFinalReport(OUTPUT, () => done(3))).toBeNull();
        expect(copilotFinalReport(OUTPUT, () => '{"type":"session.task_complete"')).toBeNull();
        expect(copilotFinalReport(OUTPUT, () => done('working'))).toBeNull();
    });
});
