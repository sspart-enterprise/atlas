// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import type { SspartIconName } from '@sspart/ui/icon';

// Agents, guard-rails and marketplace entries store Material Symbols names (Atlas 3 drew them with that font).
// Those names stay in the data; this is the @sspart icon each one shows.
// prettier-ignore
const ICON_FOR: Record<string, SspartIconName> = {
    account_tree: 'flow-lr', add: 'plus', alarm: 'clock', analytics: 'chart', android: 'phone', api: 'code',
    apps: 'grid', architecture: 'layers', arrow_downward: 'arrow-down', arrow_drop_down: 'down',
    arrow_drop_up: 'chev-up', arrow_upward: 'arrow-up', article: 'file', assistant: 'sparkle',
    auto_awesome: 'sparkle', automation: 'bolt', block: 'block', brush: 'palette', bug_report: 'bug',
    build: 'wrench', cached: 'refresh', call_merge: 'merge', campaign: 'megaphone', cards: 'layers',
    category: 'grid', change_circle: 'refresh', chat: 'msg', check: 'check', check_box: 'check-circle',
    check_circle: 'check-circle', checklist: 'list', chevron_right: 'chev', circle: 'dot',
    cleaning_services: 'tidy', close: 'x', cloud: 'globe', cloud_off: 'cloud-off', code: 'code', comment: 'msg',
    content_copy: 'copy', create: 'edit', css: 'code', csv: 'table', dashboard: 'grid',
    dashboard_customize: 'grid', delete: 'trash', description: 'file', developer_board: 'chip', dns: 'server',
    docs: 'file', done: 'check', download: 'download', draft: 'note', drag_indicator: 'grip', edit: 'edit',
    edit_note: 'note', email: 'send', enterprise: 'store', error: 'alert', event: 'calendar',
    expand_more: 'down', fact_check: 'verified', filter: 'filter', filter_alt_off: 'filter', flag: 'flag',
    flaky: 'flask', folder: 'folder', folder_open: 'folder-open', fork_right: 'branch', front_hand: 'hand',
    function: 'code', gavel: 'scale', grid_view: 'grid', group: 'users', height: 'sort', help: 'help',
    help_outline: 'help', history: 'history', home: 'home', hourglass_empty: 'hourglass', http: 'globe',
    info: 'info', input: 'arrow-right', key: 'key', label: 'tag', license: 'idcard', light: 'sun',
    lightbulb: 'bulb', link: 'link', list: 'list', loop: 'refresh', memory: 'chip', menu: 'menu',
    menu_book: 'book', merge: 'merge', merge_type: 'merge', message: 'msg', mode: 'sliders',
    monitoring: 'activity', more: 'more', more_horiz: 'more', more_vert: 'more', move: 'swap',
    newspaper: 'news', notifications: 'bell', open_in_new: 'external', output: 'arrow-right', overview: 'grid',
    palette: 'palette', password: 'key', pause: 'pause', pending: 'hourglass', person: 'user',
    play_arrow: 'play', play_circle: 'play', policy: 'shield', post: 'send', precision_manufacturing: 'bot',
    preview: 'eye', priority: 'flag', psychology: 'bulb', queue: 'list', radio: 'signal',
    radio_button_unchecked: 'circle', refresh: 'refresh', remove: 'minus', replay: 'undo', resume: 'play',
    rocket_launch: 'rocket', save: 'save', schedule: 'clock', science: 'flask', script: 'terminal',
    search: 'search', security: 'shield', select: 'check', send: 'send', settings: 'settings', shield: 'shield',
    shield_with_heart: 'shield', smart_toy: 'bot', sort: 'sort', source: 'code', speed: 'gauge',
    stack: 'layers', star: 'star', start: 'play', steps: 'flow-lr', sticky_note_2: 'note', stop: 'stop',
    stop_circle: 'stop', storage: 'database', storefront: 'store', support_agent: 'help', swap_horiz: 'swap',
    switch: 'swap', sync: 'refresh', sync_alt: 'swap', sync_disabled: 'cloud-off', tab: 'table', table: 'table',
    target: 'target', task: 'flag', task_alt: 'check-circle', terminal: 'terminal', timeline: 'trend',
    tips_and_updates: 'bulb', title: 'note', today: 'calendar', token: 'tag', travel_explore: 'globe',
    tune: 'sliders', undo: 'undo', update: 'refresh', upgrade: 'arrow-up', upload: 'upload',
    verified: 'verified', visibility: 'eye', visibility_off: 'eyeoff', warning: 'warning', web: 'globe',
    webhook: 'webhook', window: 'monitor', workflow: 'flow-lr',
};

export function iconFor(name: string | null | undefined, fallback: SspartIconName = 'bot'): SspartIconName {
    return (name && ICON_FOR[name]) || fallback;
}
