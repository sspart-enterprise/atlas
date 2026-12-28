import Box from '@mui/material/Box';
import { useDeferredMount } from '../../hooks/useDeferredMount.js';
import { COLOR } from '../../theme/colors.js';
import { HistoryTabContent } from './HistoryTabContent.js';
import { SspartSkeleton } from '@sspart/ui/loading';

function HistoryTabSkeleton() {
    return (
        <Box
            sx={{
                background: COLOR.bg.elevated,
                border: `1px solid ${COLOR.border.base}`,
                borderRadius: '12px',
                p: 2.5,
            }}
        >
            <Box sx={{ display: 'flex', gap: 0.75, mb: 2 }}>
                <SspartSkeleton variant='rect' width={120} height={28} />
                <SspartSkeleton variant='rect' width={100} height={28} />
                <SspartSkeleton variant='rect' width={100} height={28} />
            </Box>
            <SspartSkeleton variant='rect' height={200} />
        </Box>
    );
}

export function HistoryTab({ projectId }: { projectId: string }) {
    const ready = useDeferredMount();
    if (!ready) return <HistoryTabSkeleton />;
    return <HistoryTabContent projectId={projectId} />;
}
