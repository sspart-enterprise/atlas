import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import {
    GUARDRAIL_CATEGORY_META,
    type GuardrailCategory,
    type IGuardrailRule,
} from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { GuardrailRuleRow } from './GuardrailRuleRow.js';
import { SspartIcon } from '@sspart/ui/icon';

import { iconFor } from '../../theme/icons.js';
import { SspartButton } from '@sspart/ui/button';

interface Props {
    category: GuardrailCategory;
    rules: IGuardrailRule[];
    onAdd: () => void;
    onEdit: (rule: IGuardrailRule) => void;
}

export function GuardrailCategoryCard({ category, rules, onAdd, onEdit }: Props) {
    const meta = GUARDRAIL_CATEGORY_META[category];
    return (
        <Box
            sx={{
                bgcolor: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                p: 2.5,
                mb: 2,
            }}
        >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                <Box
                    sx={{
                        width: 28,
                        height: 28,
                        borderRadius: '8px',
                        bgcolor: COLOR.neutral.bg,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                    }}
                >
                    <SspartIcon
                        name={iconFor(meta.icon)}
                        size={16}
                        style={{
                            color: COLOR.brand.fg
                        }} />
                </Box>
                <Typography
                    sx={{ fontSize: 15, fontWeight: 600, color: COLOR.text.primary, flex: 1 }}
                >
                    {meta.label}
                </Typography>
                <Typography
                    sx={{
                        fontFamily: '"JetBrains Mono", monospace',
                        fontSize: 11,
                        color: COLOR.text.secondary,
                    }}
                >
                    {rules.length} rule{rules.length === 1 ? '' : 's'}
                </Typography>
            </Box>
            <Typography sx={{ fontSize: 12, color: COLOR.text.secondary, mb: 1.5, ml: 2.5 }}>
                {meta.sub}
            </Typography>

            <Box sx={{ borderTop: `1px solid ${COLOR.border.base}`, pt: 0.5 }}>
                {rules.length === 0 ? (
                    <Box sx={{ py: 2, textAlign: 'center', color: COLOR.text.secondary }}>
                        <Typography sx={{ fontSize: 12 }}>
                            No rules in this category yet.
                        </Typography>
                    </Box>
                ) : (
                    rules.map((rule) => (
                        <GuardrailRuleRow key={rule.id} rule={rule} onEdit={() => onEdit(rule)} />
                    ))
                )}
            </Box>

            <Box sx={{ pt: 1, borderTop: `1px solid ${COLOR.border.base}`, mt: 1 }}>
                <SspartButton
                    variant='ghost'
                    size="small"
                    onClick={onAdd}
                    icon='plus'
                >
                    Add rule to {meta.label}
                </SspartButton>
            </Box>
        </Box>
    );
}
