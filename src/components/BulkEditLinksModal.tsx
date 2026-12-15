import React, { useEffect, useRef, useState } from 'react';
import { X, Download, Upload, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import { LinkRow, linksToCsv, csvToEdits, downloadText } from '../utils/bulk-links';

type Change = { id: string; title: string; from: string; to: string; newTitle: string; contentType: string; destChanged: boolean };
type Result = { id: string; ok: boolean; error?: string };
const MAX_ROWS = 200;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const looksOk = (u: string, type: string) => type !== 'url' || /^https?:\/\/\S+\.\S+/i.test(u);

/** Download all dynamic links as CSV, edit destinations in a spreadsheet, upload to update them all at once. */
export const BulkEditLinksModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<Result[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch('/api/dynamic').then(async (r) => {
      if (!r.ok) throw new Error();
      setLinks(await r.json());
    }).catch(() => setLoadErr('Could not load your dynamic links. Sign in and try again.'));
  }, []);

  const onFile = async (f: File | undefined) => {
    if (!f || !links) return;
    setResults(null); setSkipped([]);
    const { edits, error } = csvToEdits(await f.text());
    if (error) { setLoadErr(error); setChanges(null); return; }
    setLoadErr('');
    const byId = new Map<string, LinkRow>(links.map((l): [string, LinkRow] => [l.id, l]));
    const out: Change[] = [], skip: string[] = [];
    for (const e of edits) {
      const cur = byId.get(e.id);
      if (!cur) { skip.push(`${e.id}: not one of your links`); continue; }
      const dest = e.destination || cur.targetUrl, title = e.title || cur.title;
      if (dest === cur.targetUrl && title === cur.title) continue;
      if (!looksOk(dest, cur.contentType)) { skip.push(`${e.id}: destination must start with http:// or https://`); continue; }
      out.push({ id: e.id, title: cur.title, from: cur.targetUrl, to: dest, newTitle: title, contentType: cur.contentType, destChanged: dest !== cur.targetUrl });
    }
    if (out.length > MAX_ROWS) { skip.push(`Only the first ${MAX_ROWS} changes are applied per run; upload again for the rest.`); out.length = MAX_ROWS; }
    setSkipped(skip); setChanges(out);
  };

  const apply = async () => {
    if (!changes?.length) return;
    setRunning(true); setProgress(0);
    const res: Result[] = [];
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i];
      const body = JSON.stringify({ id: c.id, title: c.newTitle, targetUrl: c.to, contentType: c.contentType });
      let ok = false, error = '';
      for (let attempt = 0; attempt < 2 && !ok; attempt++) {
        try {
          const r = await fetch('/api/dynamic', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
          if (r.status === 429) { await sleep(6000); continue; }
          const j = await r.json().catch(() => ({}));
          ok = r.ok; error = r.ok ? '' : (j.error || `Error ${r.status}`);
          break;
        } catch { error = 'Network error'; }
      }
      res.push({ id: c.id, ok, error });
      setProgress(i + 1);
      await sleep(700); // stay under the server's rate limit
    }
    setResults(res); setRunning(false);
  };

  const done = results?.filter((r) => r.ok).length || 0;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl dark:bg-slate-900">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">Bulk edit dynamic links</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600 cursor-pointer"><X className="h-5 w-5" /></button>
        </div>
        <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-slate-600 dark:text-slate-300">
          <li>Download your links as a CSV.</li>
          <li>Change the <b>destination</b> (and optionally <b>title</b>) column in Excel or Sheets. Don’t change the <b>id</b>.</li>
          <li>Upload it back, review the changes, and apply. Printed QR codes keep working and scan counts are kept.</li>
        </ol>
        <div className="mb-4 flex flex-wrap gap-2">
          <button type="button" disabled={!links?.length} onClick={() => links && downloadText('makeqr-dynamic-links.csv', linksToCsv(links))}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer">
            <Download className="h-3.5 w-3.5" /> Download CSV{links ? ` (${links.length})` : ''}
          </button>
          <button type="button" disabled={!links?.length || running} onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-700 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 cursor-pointer">
            <Upload className="h-3.5 w-3.5" /> Upload edited CSV
          </button>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        {links === null && !loadErr && <p className="text-xs text-slate-400">Loading your links…</p>}
        {links?.length === 0 && <p className="text-xs text-slate-500">You have no dynamic links yet.</p>}
        {loadErr && <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-rose-600"><AlertTriangle className="h-4 w-4" />{loadErr}</p>}

        {changes && !results && (
          <div className="mb-3">
            <p className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{changes.length} link(s) will change</p>
            <ul className="max-h-56 space-y-1.5 overflow-y-auto text-xs">
              {changes.map((c) => (
                <li key={c.id} className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800/60">
                  <div className="font-bold text-slate-800 dark:text-slate-100">{c.newTitle} <span className="font-mono font-normal text-slate-400">/{c.id}</span></div>
                  {c.destChanged ? <div className="break-all text-slate-500"><s>{c.from}</s> → <span className="text-emerald-600 dark:text-emerald-400">{c.to}</span></div> : <div className="text-slate-500">Title changed</div>}
                </li>))}
            </ul>
            <button type="button" disabled={running || !changes.length} onClick={apply} className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer">
              {running ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Updating {progress}/{changes.length}…</> : `Apply ${changes.length} change(s)`}
            </button>
          </div>
        )}
        {changes && changes.length === 0 && !results && <p className="text-xs text-slate-500">No changes found in that file.</p>}
        {skipped.length > 0 && !results && (
          <details className="mb-2 text-xs text-amber-700 dark:text-amber-400"><summary className="cursor-pointer font-semibold">{skipped.length} row(s) skipped</summary><ul className="mt-1 list-disc pl-5">{skipped.slice(0, 30).map((s, i) => <li key={i}>{s}</li>)}</ul></details>
        )}
        {results && (
          <div>
            <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-emerald-600"><CheckCircle2 className="h-4 w-4" /> Updated {done} of {results.length}</p>
            {results.some((r) => !r.ok) && <ul className="list-disc pl-5 text-xs text-rose-600">{results.filter((r) => !r.ok).map((r) => <li key={r.id}>{r.id}: {r.error}</li>)}</ul>}
          </div>
        )}
      </div>
    </div>
  );
};
