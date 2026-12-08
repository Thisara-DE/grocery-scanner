// The page frame and the list of routes.

import { Link, Route, Routes } from 'react-router';
import { DemoBanner } from './components/DemoBanner';
import { AddPage } from './pages/AddPage';
import { PantryPage } from './pages/PantryPage';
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
  return (
    <>
      <DemoBanner />
      <main>
        <Routes>
          <Route path="/" element={<PantryPage />} />
          <Route path="/add" element={<AddPage />} />
          <Route path="/stock/:stockId" element={<StockPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>
    </>
  );
}
