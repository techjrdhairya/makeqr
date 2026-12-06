import { auth } from '../lib/firebase';

/**
 * When the site is hosted on Firebase (makeqr.web.app) the API lives on Render. Build with VITE_API_BASE set
 * (see `npm run build:firebase`) and every /api/ call goes straight to Render from the browser, so visitors
 * always stay on makeqr.web.app and are never redirected. Empty = same origin (Render, Cloud Run, local dev).
 */
const API_BASE = String((import.meta as any).env?.VITE_API_BASE || '').replace(/\/+$/, '');
/** Turns a server-relative path like /api/files/x/raw into one that works on the current host. */
export const apiUrl = (path: string): string => (API_BASE && typeof path === 'string' && path.startsWith('/api/') ? API_BASE + path : path);

/**
 * Attaches the signed-in user's Firebase ID token to every /api/ request,
 * so the server can verify who is uploading / editing links and files.
 */
if (typeof window !== 'undefined' && !(window as any).__mqAuthFetchPatched) {
  (window as any).__mqAuthFetchPatched = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      let url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (API_BASE && url.startsWith(`${window.location.origin}/api/`)) url = url.slice(window.location.origin.length);
      if (API_BASE && url.startsWith('/api/')) { input = API_BASE + url; url = input; }
      const isApi = url.startsWith('/api/') || url.startsWith(`${window.location.origin}/api/`) || (!!API_BASE && url.startsWith(`${API_BASE}/api/`));
      const user = auth.currentUser;
      if (isApi && user) {
        const token = await user.getIdToken();
        const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
        if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
        init = { ...init, headers };
      }
    } catch {
      /* fall through unauthenticated */
    }
    return original(input, init);
  };
}
