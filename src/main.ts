import './styles.css';
import { mountApp } from './ui/app';

const root = document.querySelector<HTMLElement>('#app');

if (root) {
  mountApp(root);
}

// Service worker only in production builds. In dev it would cache Vite modules
// and make hot reload unpredictable.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(import.meta.env.BASE_URL + 'sw.js')
      .catch(() => {
        // Offline mode is a progressive enhancement: ignore registration errors.
      });
  });
}
