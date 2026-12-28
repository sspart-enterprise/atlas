import { Component } from 'react';
import type { ReactNode, ErrorInfo } from 'react';
import Box from '@mui/material/Box';
import { COLOR } from '../theme/colors.js';
import { SspartIcon } from '@sspart/ui/icon';
import { SspartButton } from '@sspart/ui/button';

import { SspartText } from '@sspart/ui/layout';

interface Props {
    children: ReactNode;
    pageName?: string;
}
interface State {
    error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
    override state: State = { error: null };

    static getDerivedStateFromError(error: Error): State {
        return { error };
    }

    override componentDidCatch(_error: Error, info: ErrorInfo) {
        if (import.meta.env.DEV) {
            console.error('[ErrorBoundary]', info.componentStack);
        }
    }

    override render() {
        if (this.state.error) {
            return (
                <Box sx={{ p: 4, textAlign: 'center' }}>
                    <Box
                        component="span"
                        aria-hidden="true"
                        sx={{
                            display: 'block',
                            color: COLOR.error.fg,
                            mb: 1.5
                        }}>
                        <SspartIcon name='alert' size={48} />
                    </Box>
                    <SspartText
                        variant='h5'
                        as='p'
                        sx={{
                            color: '#E2E8F0',
                            mb: 1
                        }}>
                        {this.props.pageName
                            ? `${this.props.pageName} failed to load`
                            : 'Something went wrong'}
                    </SspartText>
                    <SspartText
                        variant='body3'
                        mono
                        sx={{
                            color: 'rgba(226,232,240,0.45)',
                            mb: 2.5
                        }}>
                        {this.state.error.message}
                    </SspartText>
                    <SspartButton
                        tone='neutral'
                        variant='outline'
                        onClick={() => this.setState({ error: null })}>
                        Try again
                    </SspartButton>
                </Box>
            );
        }
        return this.props.children;
    }
}
