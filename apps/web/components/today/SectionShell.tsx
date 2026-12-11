'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Shared frame for every My Day section: title, count, collapse toggle, optional
 * "View all" link, an empty state, and the honest "Showing N of M" coverage line.
 */
export function SectionShell({
  title,
  count,
  shown,
  total,
  href,
  empty,
  unavailable,
  children,
}: {
  title: string;
  count: number;
  /** Items actually rendered; with `total` produces the coverage line. */
  shown?: number;
  total?: number;
  href?: string;
  empty: string;
  unavailable?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const truncated = shown !== undefined && total !== undefined && total > shown;
  return (
    <section className="rounded-lg border bg-card" aria-label={title}>
      <header className="flex items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex flex-1 items-center gap-2 text-left text-sm font-semibold"
        >
          <ChevronDown className={cn('h-4 w-4 transition-transform', !open && '-rotate-90')} aria-hidden />
          {title}
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{count}</span>
        </button>
        {href && (
          <Link href={href} className="text-xs text-primary hover:underline">
            View all
          </Link>
        )}
      </header>
      {open && (
        <div className="border-t px-4 py-2">
          {unavailable ? (
            <p className="py-3 text-sm text-muted-foreground">This section could not be loaded right now.</p>
          ) : count === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">{empty}</p>
          ) : (
            <>
              <ul className="divide-y">{children}</ul>
              {truncated && (
                <p className="pt-2 text-xs text-muted-foreground">
                  Showing {shown} of {total}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

export function Row({ children }: { children: ReactNode }) {
  return <li className="flex items-start gap-3 py-2.5">{children}</li>;
}
