import { GUARDRAIL_SEVERITY_META, type GuardrailSeverity } from '@atlas/shared';
import { SspartBadge } from '@sspart/ui/data';

const TONE = { block: 'error', ask_owner: 'brand', warn: 'warning' } as const;

export function GuardrailSeverityChip({ severity }: { severity: GuardrailSeverity }) {
    return <SspartBadge tone={TONE[severity]}>{GUARDRAIL_SEVERITY_META[severity].label}</SspartBadge>;
}
