// A thin bar above every page except sign-in: who is signed in, and a Sign out button when there is
// a Google session to end. If the server will not say who (not signed in, offline) the bar stays
// away: the pages report their own problems, and a 401 already sends the person to /signin.

import { useEffect, useState } from 'react';
import { getSession, signOut, type Session } from '../api';

interface Props {
  /** Runs after signing out. The default loads the sign-in page; a test passes its own. */
  onSignedOut?: () => void;
}

const goToSignIn = () => window.location.assign('/signin');

export function AccountBar({ onSignedOut = goToSignIn }: Props) {
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    let current = true;
    getSession().then(
      (found) => {
        if (current) setSession(found);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  if (session === null) return null;
  return (
    <div className="account-bar">
      <span className="account-email">{session.email}</span>
      {session.canSignOut && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            // signOut never rejects, so the page always moves on, even if the server was unreachable.
            void signOut().then(onSignedOut);
          }}
        >
          Sign out
        </button>
      )}
    </div>
  );
}
