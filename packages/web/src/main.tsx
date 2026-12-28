import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './theme/theme-vars.css';
// Self-hosted Inter, Anek Latin and JetBrains Mono (scripts/fetch-fonts.mjs).
import './theme/fonts.css';
import { addIcons } from '@sspart/ui/icon';
import { MORE_ICONS } from '@sspart/ui/icons-more';
import { AtlasTheme } from './theme/AtlasTheme.js';
import { App } from './App.js';
import { initWebVitalsReporter } from './perf/web-vitals.js';
import { installDialogEscapeFix } from './utils/dialogEscape.js';

void initWebVitalsReporter();

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element not found');

installDialogEscapeFix();
addIcons(MORE_ICONS);

createRoot(rootEl).render(
    <StrictMode>
        <AtlasTheme>
            <App />
        </AtlasTheme>
    </StrictMode>
);
