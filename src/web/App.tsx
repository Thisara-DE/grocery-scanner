// The page frame and the list of routes. The add-groceries page (/add) and the stock page
// (/stock/:stockId) are added here as they are built.

import { Link, Route, Routes } from 'react-router';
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
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </main>
  );
}
