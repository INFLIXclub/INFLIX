import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';

import './styles.css';
import './landing.css';

import { initInstallController } from './install';
import { Analytics } from "@vercel/analytics/react";

initInstallController();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
    <Analytics />
  </React.StrictMode>,
);