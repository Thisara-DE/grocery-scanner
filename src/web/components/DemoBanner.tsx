// A permanent notice when the server is showing demo data, so nobody mistakes it for the
// household's pantry. It asks the server once when the app opens. If that question fails the
// banner simply stays away: the pantry pages report their own load problems.

import { useEffect, useState } from 'react';
import { getHealth } from '../api';

export function DemoBanner() {
  const [demo, setDemo] = useState(false);

  useEffect(() => {
    let current = true;
    getHealth().then(
      (health) => {
        if (current) setDemo(health.demo === true);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  if (!demo) return null;
  return (
    <div className="demo-banner" role="note">
      Demo data. Nothing here is your household's pantry.
    </div>
  );
}
