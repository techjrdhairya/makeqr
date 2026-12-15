import React, { useEffect, useState } from 'react';
import { X, Flag, Trash2, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { QRConfig } from '../types';
import { CommunityTemplate, templateApi, designFromConfig, asSwatchDesign } from '../utils/templates';
import { DesignSwatch } from './DesignSwatch';

interface Props { config: QRConfig; onApply: (t: CommunityTemplate) => void; onClose: () => void }

/** Browse, use and publish community QR designs. Creators earn 1 QRoin the first time each member uses their template. */
export const TemplateGalleryModal: React.FC<Props> = ({ config, onApply, onClose }) => {
  const { user, openAuthModal } = useAuth();
  const [tab, setTab] = useState<'browse' | 'publish'>('browse');
  const [sort, setSort] = useState<'popular' | 'new'>('popular');
  const [items, setItems] = useState<CommunityTemplate[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true; setItems(null);
    templateApi.list(sort).then((r) => { if (!live) return; if (r.ok) { setEnabled(r.data.enabled); setItems(r.data.templates); } else { setMsg({ ok: false, text: r.error }); setItems([]); } });
    return () => { live = false; };
  }, [sort, reload]);

  const use = (t: CommunityTemplate) => { onApply(t); if (user) templateApi.use(t.id); setMsg({ ok: true, text: `Applied “${t.name}”.` }); };
  const publish = async () => {
    if (!user) return openAuthModal();
    setBusy(true); setMsg(null);
    const r = await templateApi.publish(name, designFromConfig(config));
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: r.error });
    setName(''); setMsg({ ok: true, text: 'Published! You earn 1 QRoin each time a new member uses it.' }); setTab('browse'); setSort('new'); setReload((n) => n + 1);
  };
  const remove = async (t: CommunityTemplate) => { const r = await templateApi.remove(t.id); if (r.ok) setReload((n) => n + 1); else setMsg({ ok: false, text: r.error }); };
  const report = async (t: CommunityTemplate) => { if (!user) return openAuthModal(); await templateApi.report(t.id); setMsg({ ok: true, text: 'Thanks, we will review it.' }); setReload((n) => n + 1); };

  const tabBtn = (id: 'browse' | 'publish', label: string) => (
    <button type="button" onClick={() => { setTab(id); setMsg(null); }} className={`rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${tab === id ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'}`}>{label}</button>
  );

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/60 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl dark:bg-slate-900">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">Community templates</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-600 cursor-pointer"><X className="h-5 w-5" /></button>
        </div>
        {!enabled ? <p className="text-sm text-slate-500">The template gallery is not available on this server.</p> : (<>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {tabBtn('browse', 'Browse')}{tabBtn('publish', 'Publish yours')}
            {tab === 'browse' && (
              <span className="ml-auto flex gap-1 text-[11px] font-bold">
                {(['popular', 'new'] as const).map((s) => <button key={s} type="button" onClick={() => setSort(s)} className={`rounded-lg px-2 py-1 cursor-pointer ${sort === s ? 'text-indigo-600 underline dark:text-indigo-400' : 'text-slate-400'}`}>{s === 'popular' ? 'Popular' : 'Newest'}</button>)}
              </span>
            )}
          </div>
          {msg && <p className={`mb-3 text-xs font-semibold ${msg.ok ? 'text-emerald-600' : 'text-rose-600'}`}>{msg.text}</p>}

          {tab === 'browse' && (items === null ? <p className="text-xs text-slate-400">Loading…</p> : items.length === 0 ? (
            <p className="text-xs text-slate-500">No templates yet. Be the first to publish one!</p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {items.map((t) => (
                <div key={t.id} className="flex flex-col items-center gap-1.5 rounded-xl border border-slate-200/70 p-3 text-center dark:border-slate-700/70">
                  <DesignSwatch design={asSwatchDesign(t)} size={72} />
                  <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">{t.name}</div>
                  <div className="text-[10px] text-slate-400">by {t.by} · {t.uses} use{t.uses === 1 ? '' : 's'}</div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => use(t)} className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer">Use</button>
                    {t.mine
                      ? <button type="button" aria-label="Delete template" onClick={() => remove(t)} className="text-slate-400 hover:text-rose-600 cursor-pointer"><Trash2 className="h-3.5 w-3.5" /></button>
                      : <button type="button" aria-label="Report template" onClick={() => report(t)} className="text-slate-300 hover:text-amber-600 cursor-pointer"><Flag className="h-3.5 w-3.5" /></button>}
                  </div>
                </div>
              ))}
            </div>
          ))}

          {tab === 'publish' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">Shares your current colours, shapes and frame style. Your content, links, logo and text are never shared. You earn 1 QRoin (up to 20 a day) the first time each member uses your template.</p>
              <div className="flex items-center gap-4">
                <DesignSwatch design={asSwatchDesign({ id: 'mine', name: 'Mine', design: designFromConfig(config) as any })} size={84} />
                <div className="flex-1 space-y-2">
                  <input value={name} onChange={(e) => setName(e.target.value.slice(0, 40))} placeholder="Template name, e.g. Ocean Breeze" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white" />
                  <button type="button" disabled={busy || name.trim().length < 2} onClick={publish} className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50 cursor-pointer">
                    {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{user ? 'Publish template' : 'Sign in to publish'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>)}
      </div>
    </div>
  );
};
