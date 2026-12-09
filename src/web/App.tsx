// The page frame and the list of routes.

import { Link, Route, Routes, useLocation } from 'react-router';
import { AccountBar } from './components/AccountBar';
import { DemoBanner } from './components/DemoBanner';
import { AddPage } from './pages/AddPage';
import { PantryPage } from './pages/PantryPage';
import { SignInPage } from './pages/SignInPage';
import { StockPage } from './pages/StockPage';

function NotFoundPage() {
  return (
    <>
      <h1>Page not found</h1>
      <p>There is nothing at this address.</p>
      <Link to="/">Back to the pantry</Link>
    </>
  );
}

export function App() {
  // Someone on the sign-in page is not signed in, so there is no account to show there (and
  // asking the server who they are would only get a 401).
  const onSignInPage = useLocation().pathname === '/signin';
  return (
    <>
      <DemoBanner />
      {!onSignInPage && <AccountBar />}
      <main>
        <Routes>
          <Route path="/signin" element={<SignInPage />} />
          <Route path="/" element={<PantryPage />} />
          <Route path="/add" element={<AddPage />} />
          <Route path="/stock/:stockId" element={<StockPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
    </>
  );
}
