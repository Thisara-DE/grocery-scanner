// The page frame and the list of routes. The stock page (/stock/:stockId) is added here when it is built.

import { Link, Route, Routes } from 'react-router';
import { AddPage } from './pages/AddPage';
import { PantryPage } from './pages/PantryPage';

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
    <main>
      <Routes>
        <Route path="/" element={<PantryPage />} />
        <Route path="/add" element={<AddPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </main>
  );
}
