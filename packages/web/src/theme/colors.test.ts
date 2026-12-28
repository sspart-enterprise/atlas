import { cssVars, palette } from '@sspart/core/tokens';
import { describe, expect, it } from 'vitest';
import { COLOR } from './colors.js';

const leaves = (o: object): string[] =>
    Object.values(o).flatMap((v: unknown) => (typeof v === 'object' && v ? leaves(v) : [String(v)]));

describe('COLOR', () => {
    it('names only variables the theme defines, and all of them', () => {
        const defined = Object.keys(cssVars(palette('dark'))).map((k) => `var(${k})`);
        expect(leaves(COLOR).sort()).toEqual(defined.sort());
    });
});
