import React, { useEffect, useState } from 'react';
import { Bell, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { noticeApi } from '../utils/shop';

/** Shows unread in-app notices (e.g. "Your QR reached 100 scans!") once per visit. */
export const NoticeToast: React.FC = () => {
  const { user } = useAuth();
  const [notices, setNotices] = useState<{ id: string; text: string }[]>([]);

  useEffect(() => {
    if (!user) { setNotices([]); return; }
    let live = true;
    const t = setTimeout(async () => {
      const r = await noticeApi.list();
      if (live && r.ok && r.data.notices.length) setNotices(r.data.notices);
    }, 4000);
    return () => { live = false; clearTimeout(t); };
  }, [user?.uid]);

  if (!notices.length) return null;
  const close = () => { setNotices([]); noticeApi.read(); };
  return (
    <div className="fixed bottom-4 right-4 z-[90] w-[min(92vw,340px)] rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl dark:border-slate-700 dark:bg-slate-900" role="status">
      <div className="mb-2 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400"><Bell className="h-3.5 w-3.5" /> What’s new</span>
        <button type="button" onClick={close} aria-label="Dismiss" className="text-slate-400 hover:text-slate-600 cursor-pointer"><X className="h-4 w-4" /></button>
      </div>
      <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-200">{notices.slice(0, 5).map((n) => <li key={n.id}>{n.text}</li>)}</ul>
    </div>
  );
};
