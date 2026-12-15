import React, { useEffect, useRef, useState } from 'react';
import { Loader2, ShieldCheck } from 'lucide-react';

/**
 * View-only PDF reader. Pages are drawn onto canvases with pdf.js, so there is no browser PDF toolbar
 * (no download / print buttons), no text selection and no right-click save. Used when a file's owner
 * turned downloads off. Note: nothing in a browser can stop a determined person from copying what they
 * can see (screenshots, network tools), but this removes every built-in way to download or print it.
 */
export const PdfCanvasViewer: React.FC<{ url: string }> = ({ url }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [pages, setPages] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const box = boxRef.current;
    if (!box) return;
    box.innerHTML = '';
    setState('loading');

    (async () => {
      try {
        const pdfjs: any = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = new Uint8Array(await res.arrayBuffer());
        const doc = await pdfjs.getDocument({ data }).promise;
        if (cancelled) return;
        setPages(doc.numPages);
        const width = Math.min(box.clientWidth || 800, 900);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          if (cancelled) return;
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: (width / base.width) * dpr });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.style.width = `${width}px`;
          canvas.style.maxWidth = '100%';
          canvas.style.height = 'auto';
          canvas.className = 'mx-auto mb-3 rounded-lg bg-white shadow-sm';
          box.appendChild(canvas);
          await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
          if (n === 1) setState('ready');
        }
        setState('ready');
      } catch (e) {
        console.error('PDF view failed:', e);
        if (!cancelled) setState('error');
      }
    })();

    return () => { cancelled = true; };
  }, [url]);

  // Block the usual save / print shortcuts and the context menu while this viewer is on screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && ['s', 'p'].includes(e.key.toLowerCase())) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="w-full" onContextMenu={(e) => e.preventDefault()}>
      <style>{'@media print { .pdf-view-only { display: none !important; } }'}</style>
      {state === 'loading' && <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading document…</div>}
      {state === 'error' && <p className="py-10 text-center text-sm font-semibold text-rose-600">This document can’t be previewed right now. Please try again later.</p>}
      <div ref={boxRef} className="pdf-view-only max-h-[min(620px,70dvh)] select-none overflow-y-auto rounded-xl" style={{ userSelect: 'none', WebkitUserSelect: 'none' }} />
      {state === 'ready' && <p className="mt-2 flex items-center justify-center gap-1.5 text-[11px] text-slate-400"><ShieldCheck className="h-3.5 w-3.5" /> View-only document · {pages} page{pages === 1 ? '' : 's'}</p>}
    </div>
  );
};
