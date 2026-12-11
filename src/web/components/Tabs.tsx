// The tab bar of the pantry page. Each tab is a real address, so the back button, a reload and
// a bookmark all land on the tab you were on.

import type { Ref } from 'react';
import { NavLink } from 'react-router';

const TABS = [
  { label: 'Current stock', to: '/' },
  { label: 'Recipes', to: '/recipes' },
  { label: 'Publix BOGO', to: '/bogo' },
];

/**
 * The address of the tab `step` places after the one at `pathname` (-1 for the one before), or
 * null past either end or when `pathname` is not a tab. A trailing slash still names the tab.
 */
export function tabPathAfter(pathname: string, step: number): string | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  const index = TABS.findIndex((tab) => tab.to === path);
  if (index === -1) return null;
  return TABS[index + step]?.to ?? null;
}

/** `ref`: the bar itself, so the pantry page can tell which touches start on or below it. */
export function Tabs({ ref }: { ref?: Ref<HTMLElement> }) {
  return (
    <nav ref={ref} className="tabs" aria-label="Pantry sections">
      {/* NavLink sets aria-current="page" on the tab you are on. `end` stops "/" from counting
          as current on every other address too. */}
      {TABS.map((tab) => (
        <NavLink key={tab.to} to={tab.to} end>
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
