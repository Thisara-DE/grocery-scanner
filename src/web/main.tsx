// Starts the app in the browser: the pantry data (PantryProvider) is outside the router so it
// survives moving between pages.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { PantryProvider } from './usePantry';
import './styles.css';

const rootElement = document.getElementById('root');
if (rootElement === null) throw new Error('index.html has no #root element');

createRoot(rootElement).render(
  <StrictMode>
    <PantryProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </PantryProvider>
  </StrictMode>,
);
