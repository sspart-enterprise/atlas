// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { SspartIcon, type SspartIconName } from '@sspart/ui/icon';
import { renderToStaticMarkup } from 'react-dom/server';

const shape = (html: string) => {
    const el = document.createElement('div');
    el.innerHTML = html;
    return el.querySelector('svg')!.innerHTML;
};

/** The drawn icons called `name` inside `root`. The library's svg carries no name, so this compares the drawing. */
export function iconsNamed(name: SspartIconName, root: ParentNode = document): SVGSVGElement[] {
    const wanted = shape(renderToStaticMarkup(<SspartIcon name={name} />));
    return [...root.querySelectorAll('svg')].filter((svg) => svg.innerHTML === wanted);
}

export const hasIcon = (root: ParentNode, name: SspartIconName) => iconsNamed(name, root).length > 0;
