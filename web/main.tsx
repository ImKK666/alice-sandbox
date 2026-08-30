import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.tsx';
import { T } from './i18n/text.ts';
import './styles.css';
import './print.css';

const root = document.getElementById('root');
if (root === null) throw new Error(T.uiErrors.noRoot);
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
