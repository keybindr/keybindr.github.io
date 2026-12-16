import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
// Fonts are bundled with the app (via Fontsource) rather than loaded from
// Google Fonts, so no visitor data is sent to a third party.
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/700.css';
import '@fontsource/fira-code/400.css';
import '@fontsource/fira-code/500.css';
import '@fontsource/fira-code/700.css';
import './index.css';

// Outer last-resort boundary: catches anything that escapes App's own boundary.
const crashFallback = (
  <div style={{ color: '#ffb3b3', padding: '40px', textAlign: 'center', fontFamily: 'system-ui' }}>
    <h2 style={{ marginBottom: '12px' }}>Something went wrong</h2>
    <p>Please refresh the page to recover your session.</p>
  </div>
);

createRoot(document.getElementById('root')).render(
  <ErrorBoundary fallback={crashFallback}>
    <App />
  </ErrorBoundary>
);
