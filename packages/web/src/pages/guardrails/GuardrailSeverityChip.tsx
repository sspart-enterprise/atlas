// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { GUARDRAIL_SEVERITY_META, type GuardrailSeverity } from '@atlas/shared';
import { SspartBadge } from '@sspart/ui/data';

const TONE = { block: 'error', ask_owner: 'brand', warn: 'warning' } as const;

export function GuardrailSeverityChip({ severity }: { severity: GuardrailSeverity }) {
    return <SspartBadge tone={TONE[severity]}>{GUARDRAIL_SEVERITY_META[severity].label}</SspartBadge>;
}
