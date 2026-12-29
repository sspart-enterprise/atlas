// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import Box from '@mui/material/Box';
import { SspartSelect } from '@sspart/ui/inputs';
import { SspartPagination, SspartText } from '@sspart/ui/layout';

interface Props {
    page: number;
    limit: number;
    total: number;
    options: readonly number[];
    onChange: (page: number, limit: number) => void;
}

/** "Showing 1–20 of 45", rows per page and the page buttons, under a list. */
export function PageFooter({ page, limit, total, options, onChange }: Props) {
    return (
        <Box
            sx={{
                mt: 3,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1.5,
                flexWrap: 'wrap',
            }}
        >
            <SspartText variant="caption" tone="secondary" mono as="p">
                Showing {(page - 1) * limit + 1}–{Math.min(page * limit, total)} of {total}
            </SspartText>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                <Box sx={{ minWidth: 110 }}>
                    <SspartSelect
                        label="Rows"
                        value={limit}
                        onChange={(v) => onChange(1, Number(v))}
                        options={options.map((n) => ({ value: n, label: String(n) }))}
                    />
                </Box>
                <SspartPagination
                    page={page}
                    pageCount={Math.ceil(total / limit)}
                    onChange={(p) => onChange(p, limit)}
                />
            </Box>
        </Box>
    );
}
