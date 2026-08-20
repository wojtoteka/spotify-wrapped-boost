'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** Odnosnik w gornym pasku, ktory sam oznacza biezaca strone. */
export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const active = href === '/' ? pathname === '/' : pathname.startsWith(href);

  return (
    <Link href={href} aria-current={active ? 'page' : undefined}>
      {children}
    </Link>
  );
}
