import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';
import { useDeferredMount } from '../../hooks/useDeferredMount.js';
import { COLOR } from '../../theme/colors.js';
import { HistoryTabContent } from './HistoryTabContent.js';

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
                <Skeleton
                    variant="rectangular"
                    width={120}
                    height={28}
                    sx={{ borderRadius: '6px' }}
                />
                <Skeleton
                    variant="rectangular"
                    width={100}
                    height={28}
                    sx={{ borderRadius: '6px' }}
                />
                <Skeleton
                    variant="rectangular"
                    width={100}
                    height={28}
                    sx={{ borderRadius: '6px' }}
                />
            </Box>
            <Skeleton variant="rectangular" height={200} sx={{ borderRadius: '10px' }} />
        </Box>
    );
}

export function HistoryTab({ projectId }: { projectId: string }) {
    const ready = useDeferredMount();
    if (!ready) return <HistoryTabSkeleton />;
    return <HistoryTabContent projectId={projectId} />;
}
