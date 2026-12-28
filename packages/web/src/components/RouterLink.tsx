import { forwardRef, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** The router's Link under the name library parts use: they pass `href`. */
export const RouterLink = forwardRef<
    HTMLAnchorElement,
    AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }
>(function RouterLink({ href, ...rest }, ref) {
    return <Link ref={ref} to={href} {...rest} />;
});

/** The keyboard's way into a row whose click is for the mouse. */
export function RowLink({ href, children }: { href: string; children: ReactNode }) {
    return (
        <RouterLink href={href} onClick={(e) => e.stopPropagation()} style={{ fontWeight: 600 }}>
            {children}
        </RouterLink>
    );
}
