import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { MOBILE_SHELL } from '../../theme/tokens.js';
import { COLOR } from '../../theme/colors.js';
import { usePageTitle } from './PageTitleContext.js';
import { HeaderMascot } from '../HeaderMascot.js';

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
                    <Typography
                        sx={{
                            fontSize: 17,
                            fontWeight: 600,
                            color: COLOR.text.primary,
                            lineHeight: 1.2,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {title}
                    </Typography>
                    {page?.subtitle && (
                        <Typography
                            component="div"
                            sx={{
                                fontSize: 12,
                                color: COLOR.text.secondary,
                                lineHeight: 1.2,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {page.subtitle}
                        </Typography>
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
