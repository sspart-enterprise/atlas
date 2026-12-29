// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useDeferredMount } from './useDeferredMount.js';

describe('useDeferredMount', () => {
    it('returns true immediately so tab content mounts synchronously', () => {
        const { result } = renderHook(() => useDeferredMount());
        expect(result.current).toBe(true);
    });
});
