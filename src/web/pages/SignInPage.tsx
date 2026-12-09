// Where a signed-out visitor lands. The link is a plain <a>, not a router Link: the browser must
// load /auth/google from the server (which redirects to Google), not draw another page in place.

import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { getHealth } from '../api';

// Sentences for the `?error=` values the server redirects here with. The query string is typed
// by whoever made the link, so it is only ever a key into this list, never shown itself.
const ERROR_SENTENCES: Record<string, string> = {
  not_in_household: 'This Google account is not part of the household. Try another account.',
  signin_failed: 'Sign-in did not finish. Try again.',
};

export function SignInPage() {
  const [params] = useSearchParams();
  // null until the server has answered; then whether it offers Google sign-in.
  const [googleSignIn, setGoogleSignIn] = useState<boolean | null>(null);

  useEffect(() => {
    let current = true;
    getHealth().then(
      (health) => {
        if (current) setGoogleSignIn(health.googleSignIn === true);
      },
      // The server could not be asked: offer the link anyway, the server decides what happens.
      () => {
        if (current) setGoogleSignIn(true);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  const errorCode = params.get('error');
  const errorSentence =
    errorCode !== null && Object.hasOwn(ERROR_SENTENCES, errorCode)
      ? ERROR_SENTENCES[errorCode]
      : null;

  return (
    <section className="sign-in">
      {/* Decorative: the heading already says what this is. Drawn by CSS rather than an <img>
          only to keep a test simple: it checks that a hostile `?error=` value cannot add an
          image, by asserting the page has none. An <img> here would be safe too. */}
      <span className="sign-in-icon" aria-hidden="true" />
      <h1>Pantry</h1>
      <p>Sign in to see the household pantry.</p>
      {errorSentence !== null && (
        <p className="sign-in-error" role="alert">
          {errorSentence}
        </p>
      )}
      {googleSignIn === true && (
        <a className="button" href="/auth/google">
          Sign in with Google
        </a>
      )}
      {googleSignIn === false && <p>Sign-in is not set up on this server.</p>}
    </section>
  );
}
