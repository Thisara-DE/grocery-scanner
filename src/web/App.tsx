// The page frame and the list of routes.

import { Link, Route, Routes, useLocation } from 'react-router';
import { AccountBar } from './components/AccountBar';
import { DemoBanner } from './components/DemoBanner';
import { AddPage } from './pages/AddPage';
import { BogoTab } from './pages/BogoTab';
import { CurrentStockTab } from './pages/CurrentStockTab';
import { DateTrialPage } from './pages/DateTrialPage';
import { NotBuiltTab } from './pages/NotBuiltTab';
import { PantryLayout } from './pages/PantryLayout';
import { SignInPage } from './pages/SignInPage';
import { StockPage } from './pages/StockPage';
import { UseUpPage } from './pages/UseUpPage';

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
          {/* The pantry page: one frame (header, search, tabs) around the page of each tab. */}
          <Route element={<PantryLayout />}>
            <Route index element={<CurrentStockTab />} />
            <Route path="recipes" element={<NotBuiltTab message="Recipes are not built yet." />} />
            <Route path="bogo" element={<BogoTab />} />
          </Route>
          <Route path="/add" element={<AddPage />} />
          <Route path="/use" element={<UseUpPage />} />
          {/* A trial of the date reader for the household to open by address; no link leads here. */}
          <Route path="/date-trial" element={<DateTrialPage />} />
          <Route path="/stock/:stockId" element={<StockPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
    </>
  );
}
