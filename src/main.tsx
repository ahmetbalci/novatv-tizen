import './polyfills';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/global.css';

// Disable UI motion on older Tizen TVs (e.g. Tizen 3.0 / 49MU8000 / Chrome 47),
// while keeping full 60fps GPU-composited animations on modern OLED TVs (e.g. S90D / Tizen 8.0 / Chrome 108)
const chromeMatch = /Chrome\/(\d+)/i.exec(navigator.userAgent);
if (chromeMatch && Number(chromeMatch[1]) < 75) {
  document.body.classList.add('legacy-tv');
}

window.__NOVATV_MOUNTED__ = true;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
