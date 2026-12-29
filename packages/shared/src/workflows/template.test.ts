// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { parseOutputLines, renderTemplate, secretRefs } from './template.js';

describe('renderTemplate', () => {
    it('replaces known vars and lists unknown ones', () => {
        expect(renderTemplate('{{a}}/x/{{b}}', { a: '1' })).toEqual({ text: '1/x/', missing: ['b'] });
    });
    it('lists each missing var once and allows spaces and dots', () => {
        expect(renderTemplate('{{ b.c }}{{b.c}}', {})).toEqual({ text: '', missing: ['b.c'] });
        expect(renderTemplate('{{ b.c }}', { 'b.c': 'v' }).text).toBe('v');
    });
    it('leaves secret references alone', () => {
        expect(renderTemplate('{{secret:TOKEN}}', {})).toEqual({ text: '{{secret:TOKEN}}', missing: [] });
    });
    it('does not treat Object.prototype keys as vars', () => {
        expect(renderTemplate('{{constructor}}', {})).toEqual({ text: '', missing: ['constructor'] });
    });
});

describe('secretRefs', () => {
    it('finds each secret name once', () => {
        expect(secretRefs('{{secret:TOKEN}} {{a}} {{secret:TOKEN}} {{secret:B_2}}')).toEqual(['TOKEN', 'B_2']);
        expect(secretRefs('none')).toEqual([]);
    });
});

describe('parseOutputLines', () => {
    it('keeps KEY=value lines, later lines win, ignores the rest', () => {
        expect(parseOutputLines('a=1\nbad line\nA_2=x=y\na=2')).toEqual({ a: '2', A_2: 'x=y' });
    });
    it('handles CRLF and rejects bad keys', () => {
        expect(parseOutputLines('a=1\r\n1x=2\r\nb.c=3\r\n=4')).toEqual({ a: '1' });
    });
    it('caps at 64 keys but still lets existing keys update', () => {
        const lines = Array.from({ length: 70 }, (_, i) => `k${i}=v`);
        expect(Object.keys(parseOutputLines(lines.join('\n')))).toHaveLength(64);
        expect(parseOutputLines([...lines, 'k0=new'].join('\n'))['k0']).toBe('new');
    });
    it('truncates values to 4096 chars', () => {
        expect(parseOutputLines(`a=${'x'.repeat(5000)}`)['a']).toHaveLength(4096);
    });
});
