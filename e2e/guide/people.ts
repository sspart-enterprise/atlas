// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
// The invented company in the user guide's screenshots. Nobody here is real.
export const ADMIN = { email: 'alex@acme.example', display_name: 'Alex Rivera', password: 'guide-stack-only-password' };
export const AUTH_STATE = '/tmp/atlas-guide/auth.json';

export const PEOPLE = [
    ['Priya Nair', 'admin'],
    ['Tomás Oliveira', 'member'],
    ['Hannah Weiss', 'member'],
    ['Kenji Watanabe', 'member'],
    ['Amara Okafor', 'member'],
    ['Lucas Meyer', 'member'],
    ['Sofia Rossi', 'member'],
    ['Daniel Cohen', 'member'],
    ['Mei Lin', 'member'],
    ['Oskar Lindqvist', 'member'],
    ['Fatima Haddad', 'member'],
] as const;

export const TEAMS = [
    { name: 'Storefront', group: 'atlas-storefront', from: 0 },
    { name: 'Billing', group: 'atlas-billing', from: 1 },
    { name: 'Mobile', group: 'atlas-mobile', from: 2 },
] as const;
