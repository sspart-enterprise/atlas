import Box from '@mui/material/Box';
import { MOBILE_SHELL } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { usePageTitle } from './PageTitleContext.js';
import { HeaderMascot } from '../HeaderMascot.js';
import { SspartText } from '@sspart/ui/layout';

export function MobileAppBar() {
    const page = usePageTitle();
    const title = page?.title ?? 'Atlas';

    return (
        <Box
            component="header"
            sx={{
                flexShrink: 0,
                background: COLOR.bg.elevated,
                borderBottom: `1px solid ${COLOR.border.base}`,
                paddingTop: 'env(safe-area-inset-top)',
            }}
        >
            <Box
                sx={{
                    height: MOBILE_SHELL.appBarHeight,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1,
                    px: 1.5,
                }}
            >
                <Box sx={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                    <SspartText variant='h6' truncate as='p'>
                        {title}
                    </SspartText>
                    {page?.subtitle && (
                        <SspartText variant='caption' tone='secondary' truncate as='div'>
                            {page.subtitle}
                        </SspartText>
                    )}
                </Box>
                {/* Mascot — same live idle/working signal as the desktop topbar. */}
                <HeaderMascot size={32} />
                {page?.trailing && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                        {page.trailing}
                    </Box>
                )}
            </Box>
        </Box>
    );
}
