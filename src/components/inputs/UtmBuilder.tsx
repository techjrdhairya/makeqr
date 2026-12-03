import React, { useState } from 'react';
import { Tag, ChevronDown } from 'lucide-react';

const FIELDS = [
  { key: 'utm_source', label: 'Source', placeholder: 'poster, flyer, newsletter' },
  { key: 'utm_medium', label: 'Medium', placeholder: 'qr' },
  { key: 'utm_campaign', label: 'Campaign', placeholder: 'diwali-sale' },
] as const;

const parse = (url: string): URL | null => {
  if (!url.trim()) return null;
  try { return new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`); } catch { return null; }
};

/** Adds / edits utm_source, utm_medium and utm_campaign on the destination link so scans show up in Google Analytics. */
export const UtmBuilder: React.FC<{ url: string; onChange: (url: string) => void }> = ({ url, onChange }) => {
  const [open, setOpen] = useState(false);
  const parsed = parse(url);

  const setParam = (key: string, value: string) => {
    const u = parse(url);
    if (!u) return;
    if (value) u.searchParams.set(key, value); else u.searchParams.delete(key);
    onChange(u.toString());
  };

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-bold text-slate-600 dark:text-slate-300"
      >
        <span className="inline-flex items-center gap-1.5"><Tag className="h-3.5 w-3.5" /> Campaign tracking (UTM)</span>
        <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-2 border-t border-slate-200 p-3.5 dark:border-slate-700">
          {!parsed && <p className="text-[11px] text-slate-500 dark:text-slate-400">Enter a website link above first.</p>}
          <div className="grid gap-2 sm:grid-cols-3">
            {FIELDS.map((f) => (
              <label key={f.key} className="block text-[11px] font-bold text-slate-500 dark:text-slate-400">
                {f.label}
                <input
                  disabled={!parsed}
                  value={parsed?.searchParams.get(f.key) || ''}
                  onChange={(e) => setParam(f.key, e.target.value)}
                  placeholder={f.placeholder}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-normal text-slate-900 outline-none focus:border-indigo-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </label>
            ))}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">The tags are added to your link, so Google Analytics can show which poster or flyer brought each visit.</p>
        </div>
      )}
    </div>
  );
};
