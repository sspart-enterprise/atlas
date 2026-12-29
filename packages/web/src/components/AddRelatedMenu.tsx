// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartIconButton } from '@sspart/ui/button';
import { SspartMenu, type SspartMenuItem } from '@sspart/ui/overlays';

interface Props {
    options: SspartMenuItem[];
    label?: string;
}

/** The `+` beside an issue title: "Link an item", "Add dependency". */
export function AddRelatedMenu({ options, label = 'Add related item' }: Props) {
    if (options.length === 0) return null;
    return (
        <SspartMenu
            items={options}
            align="left"
            trigger={(open, expanded) => (
                <SspartIconButton
                    icon="plus"
                    label={label}
                    variant="outline"
                    size="small"
                    aria-haspopup="menu"
                    aria-expanded={expanded}
                    onClick={open}
                />
            )}
        />
    );
}
