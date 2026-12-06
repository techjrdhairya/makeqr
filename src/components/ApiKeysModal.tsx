import React, { useEffect, useState } from 'react';
import { X, Copy, Check, KeyRound, Trash2, Loader2 } from 'lucide-react';

type Key = { kid: string; label: string; prefix: string; createdAt: number; lastUsedAt: number; uses: number };
type Res<T> = { ok: true; data: T } | { ok: false; error: string };
async function call<T>(url: string, method = 'GET', body?: unknown): Promise<Res<T>> {
  try {
    const r = await fetch(url, { method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, data: j as T } : { ok: false, error: j.error || 'Something went wrong.' };
  } catch { return { ok: false, error: 'Could not reach the server.' }; }
}

/** Create and revoke API keys for the MakeQR developer API (dynamic links). */
export const ApiKeysModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-site';

  const load = async () => {
    const r = await call<{ enabled: boolean; keys: Key[] }>('/api/keys');
    if (r.ok) { setEnabled(r.data.enabled); setKeys(r.data.keys); } else { setErr(r.error); setKeys([]); }
  };
  useEffect(() => { load(); }, []);

  const create = async () => {
    setBusy(true); setErr(''); setFresh(null);
    const r = await call<{ key: string }>('/api/keys', 'POST', { label });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setFresh(r.data.key); setLabel(''); load();
  };
  const revoke = async (k: Key) => {
    if (!window.confirm(`Revoke “${k.label}”? Apps using this key will stop working immediately.`)) return;
    const r = await call<unknown>(`/api/keys/${encodeURIComponent(k.kid)}`, 'DELETE');
    if (!r.ok) setErr(r.error); else load();
  };
  const copy = (id: string, text: string) => { navigator.clipboard?.writeText(text); setCopied(id); setTimeout(() => setCopied(null), 1500); };

  const create_ex = `curl -X POST ${origin}/api/v1/links \\
  -H "Authorization: Bearer YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"url":"https://example.com/offer","title":"Spring offer"}'`;
  const patch_ex = `curl -X PATCH ${origin}/api/v1/links/LINK_ID \\
  -H "Authorization: Bearer YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"url":"https://example.com/new-offer"}'`;
  const list_ex = `curl ${origin}/api/v1/links -H "Authorization: Bearer YOUR_KEY"`;

  const Code: React.FC<{ id: string; text: string }> = ({ id, text }) => (
    <div className="relative">
      <pre className="overflow-x-auto rounded-xl bg-slate-900 p-3 pr-10 text-[11px] leading-relaxed text-slate-100">{text}</pre>
      <button type="button" aria-label="Copy" onClick={() => copy(id, text)} className="absolute right-2 top-2 text-slate-400 hover:text-white cursor-pointer">{copied === id ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}</button>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl dark:bg-slate-900">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-lg font-extrabold text-slate-900 dark:text-white"><KeyRound className="h-5 w-5 text-indigo-500" /> Developer API</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600 cursor-pointer"><X className="h-5 w-5" /></button>
        </div>
        {!enabled ? <p className="text-sm text-slate-500">API keys need the cloud-enabled server and aren’t available here.</p> : (<>
          <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">Create and update your dynamic QR links from your own website or app. Keys can only manage <b>your</b> links, never delete them, and are limited to 60 requests a minute.</p>

          {fresh && (
            <div className="mb-4 rounded-xl border border-emerald-300 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-950/30">
              <p className="mb-1 text-xs font-bold text-emerald-700 dark:text-emerald-300">Copy your key now. It won’t be shown again.</p>
              <div className="flex items-center gap-2"><code className="flex-1 break-all text-xs text-slate-800 dark:text-slate-100">{fresh}</code>
                <button type="button" onClick={() => copy('fresh', fresh)} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-bold text-white cursor-pointer">{copied === 'fresh' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} Copy</button></div>
            </div>
          )}
          {err && <p className="mb-3 text-xs font-semibold text-rose-600">{err}</p>}

          <div className="mb-4 flex gap-2">
            <input value={label} onChange={(e) => setLabel(e.target.value.slice(0, 40))} placeholder="Key name, e.g. My website" className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
            <button type="button" disabled={busy || (keys?.length ?? 0) >= 3} onClick={create} className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer">{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Create key</button>
          </div>

          {keys === null ? <p className="text-xs text-slate-400">Loading…</p> : keys.length === 0 ? <p className="mb-4 text-xs text-slate-500">No keys yet (you can create up to 3).</p> : (
            <ul className="mb-5 space-y-2">{keys.map((k) => (
              <li key={k.kid} className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
                <div className="min-w-0"><div className="truncate text-sm font-bold text-slate-800 dark:text-slate-100">{k.label}</div>
                  <div className="text-[11px] text-slate-500">{k.prefix}… · created {new Date(k.createdAt).toLocaleDateString()} · {k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleDateString()}` : 'never used'}</div></div>
                <button type="button" aria-label="Revoke key" onClick={() => revoke(k)} className="text-slate-400 hover:text-rose-600 cursor-pointer"><Trash2 className="h-4 w-4" /></button>
              </li>))}
            </ul>
          )}

          <div className="space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Create a link</div><Code id="c" text={create_ex} />
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Change where a link points (the QR stays the same)</div><Code id="p" text={patch_ex} />
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">List your links with scan counts</div><Code id="l" text={list_ex} />
            <p className="text-[11px] text-slate-500">Optional fields: <code>slug</code> (custom short path) when creating. Responses include <code>shortUrl</code>: turn it into a QR code with any generator, or open it in MakeQR to style it. Keep your key secret and use it only from a server.</p>
          </div>
        </>)}
      </div>
    </div>
  );
};
