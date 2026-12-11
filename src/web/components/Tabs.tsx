// The tab bar of the pantry page. Each tab is a real address, so the back button, a reload and
// a bookmark all land on the tab you were on.

import { NavLink } from 'react-router';

const TABS = [
  { label: 'Current stock', to: '/' },
  { label: 'Recipes', to: '/recipes' },
  { label: 'Publix BOGO', to: '/bogo' },
];

export function Tabs() {
  return (
    <nav className="tabs" aria-label="Pantry sections">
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
