// The frame of the pantry page: header, error banner, search box, "Updated / Refresh" line and
// the tab bar. The page of the chosen tab is drawn below it by <Outlet />.
// The search text lives here, so it stays when you switch tabs.

import { useId, useRef, useState } from 'react';
import { Link, Outlet, useOutletContext } from 'react-router';
import { Tabs } from '../components/Tabs';
import { LOCALE } from '../dates';
import { messageFor } from '../messages';
import { usePantry } from '../usePantry';
import { useTabSwipe } from '../useTabSwipe';

/** What the layout hands to the tab pages through <Outlet context>. */
interface PantryOutletContext {
  query: string;
}

/** For a tab page: the text in the search box. */
export function usePantryOutlet(): PantryOutletContext {
  return useOutletContext<PantryOutletContext>();
}

/** '14:05': 24-hour local time. `h23` keeps midnight as 00 (some locales write 24). */
function formatTime(date: Date): string {
  return new Intl.DateTimeFormat(LOCALE, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

export function PantryLayout() {
  const { snapshot, status, loadedAt, errorCode, refresh } = usePantry();
  const [query, setQuery] = useState('');
  const searchId = useId();
  // A sideways swipe on the tab bar or anywhere below it changes tab.
  const tabBar = useRef<HTMLElement>(null);
  useTabSwipe(tabBar);

  return (
    // `pantry-page` lets the CSS give this page (only) a wider column for the stock table.
    <div className="pantry-page">
      <header className="page-header">
        <h1>Pantry</h1>
        <div className="header-actions">
          <Link className="button secondary" to="/use">
            Use up
          </Link>
          <Link className="button" to="/add">
            Add groceries
          </Link>
        </div>
      </header>

      {status === 'error' && (
        <div className="banner" role="alert">
          <p>{messageFor(errorCode ?? '')}</p>
          <button type="button" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      )}

      {snapshot === null ? (
        status === 'loading' && <p role="status">Loading the pantry…</p>
      ) : (
        <>
          <div className="search">
            <label htmlFor={searchId}>Search pantry</label>
            <input
              id={searchId}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {loadedAt !== null && (
            <p className="freshness">
              <button type="button" className="secondary" onClick={() => void refresh()}>
                Refresh
              </button>{' '}
              <span>Updated {formatTime(loadedAt)}</span>
            </p>
          )}

          <Tabs ref={tabBar} />
          <Outlet context={{ query } satisfies PantryOutletContext} />
        </>
      )}
    </div>
  );
}
