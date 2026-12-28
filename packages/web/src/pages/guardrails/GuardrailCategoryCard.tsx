import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import AddRounded from '@mui/icons-material/AddRounded';
import {
    GUARDRAIL_CATEGORY_META,
    type GuardrailCategory,
    type IGuardrailRule,
} from '@atlas/shared';
import { COLOR } from '../../theme/colors.js';
import { GuardrailRuleRow } from './GuardrailRuleRow.js';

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
                    <Box
                        component="span"
                        className="material-symbols-rounded"
                        aria-hidden="true"
                        sx={{ fontSize: 16, color: COLOR.brand.fg }}
                    >
                        {meta.icon}
                    </Box>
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
                <Button
                    size="small"
                    onClick={onAdd}
                    startIcon={<AddRounded sx={{ fontSize: 16 }} />}
                    sx={{
                        textTransform: 'none',
                        fontSize: 12,
                        color: COLOR.brand.fg,
                        fontWeight: 500,
                    }}
                >
                    Add rule to {meta.label}
                </Button>
            </Box>
        </Box>
    );
}
