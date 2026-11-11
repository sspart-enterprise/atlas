import type { ExternalNotificationProvider } from '@atlas/shared';
import { emailTransport } from './email.js';
import { slackTransport } from './slack.js';
import { teamsTransport } from './teams.js';
import { telegramTransport } from './telegram.js';
import type { ExternalNotificationTransport } from './types.js';

export const transports: Record<ExternalNotificationProvider, ExternalNotificationTransport> = {
    telegram: telegramTransport,
    teams: teamsTransport,
    slack: slackTransport,
    email: emailTransport,
};
