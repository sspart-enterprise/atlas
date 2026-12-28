import { memo } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import type { IGuardrailRule } from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { GuardrailSeverityChip } from './GuardrailSeverityChip.js';
import { InlineRuleText } from './InlineRuleText.js';
import { SspartText } from '@sspart/ui/layout';

interface Props {
    rule: IGuardrailRule;
    onEdit: () => void;
}

// Phase 1.5b perf — wrap in React.memo so re-renders of the parent
// Guardrails page (state churn on tab switch, etc.) skip re-rendering
// every rule row when the rule prop is referentially stable.
export const GuardrailRuleRow = memo(function GuardrailRuleRow({ rule, onEdit }: Props) {
    return (
        <ButtonBase
            onClick={onEdit}
            sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                width: '100%',
                textAlign: 'left',
                gap: 0.375,
                py: 1.25,
                px: 0.75,
                borderRadius: '6px',
                cursor: 'pointer',
                '&:hover': { bgcolor: COLOR.neutral.bg },
                transition: 'background 120ms ease',
            }}
        >
            {/* Row 1: title (1 line, ellipsis) + severity chip pinned right */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                <SspartText
                    variant='body3'
                    weight={500}
                    truncate
                    as='span'
                    sx={{
                        display: 'block',
                        flex: 1,
                        minWidth: 0
                    }}>
                    <InlineRuleText text={rule.rule_text} />
                </SspartText>
                <Box sx={{ flexShrink: 0 }}>
                    <GuardrailSeverityChip severity={rule.severity} />
                </Box>
            </Box>
            {/* Row 2: detail — unlimited lines, wraps naturally */}
            {rule.detail && (
                <SspartText
                    variant='caption'
                    tone='secondary'
                    sx={{
                        display: 'block'
                    }}>
                    <InlineRuleText text={rule.detail} />
                </SspartText>
            )}
        </ButtonBase>
    );
});
