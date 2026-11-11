import { describe, expect, it } from 'vitest';
import { RUNNER_CLOSE, RUNNER_PROTOCOL_VERSION } from './index.js';

describe('runner protocol constants', () => {
    it('pins the protocol version and close codes both sides agree on', () => {
        expect(RUNNER_PROTOCOL_VERSION).toBe(3);
        expect(RUNNER_CLOSE).toEqual({ refused: 4400, replaced: 4409 });
    });
});
