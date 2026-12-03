import QRCodeStyling from 'qr-code-styling';
import { QRConfig, SavedQR } from '../types';
import { DEFAULT_CONFIG } from './qr-constants';
import { buildQRCodeStylingOptions, compositeFramedQR, getConfigPayload } from './qr-generator';

const safeName = (s: string) => (s || 'qr-code').replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'qr-code';
const csvCell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

// Re-render a saved QR at 1024px; returns base64 PNG (no prefix) or null on failure.
async function renderHighRes(item: SavedQR): Promise<string | null> {
  try {
    const cfg = { ...DEFAULT_CONFIG, ...item.config } as QRConfig;
    const qr = new QRCodeStyling(buildQRCodeStylingOptions(cfg, 1024));
    const blob = (await qr.getRawData('png')) as Blob | null;
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext('2d')?.drawImage(img, 0, 0);
      const framed = await compositeFramedQR(canvas, cfg, 1024);
      return framed.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/** Downloads every saved QR code as PNGs inside one ZIP, plus an index.csv. Returns the number exported. */
export async function exportAllSavedQRsZip(items: SavedQR[], onProgress?: (done: number, total: number) => void): Promise<number> {
  if (!items.length) return 0;
  const mod = await import('jszip');
  const JSZipCtor = (mod.default || mod) as unknown as typeof import('jszip');
  const zip = new JSZipCtor();
  const folder = zip.folder('makeqr_saved_codes')!;
  const rows: string[] = ['file,name,type,content,folder,tags,created'];
  const used = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    let base64 = await renderHighRes(item);
    if (!base64 && item.previewThumbnail) base64 = item.previewThumbnail.replace(/^data:image\/\w+;base64,/, '');
    if (base64) {
      let file = `${String(i + 1).padStart(3, '0')}_${safeName(item.name)}.png`;
      while (used.has(file)) file = file.replace('.png', '_x.png');
      used.add(file);
      folder.file(file, base64, { base64: true });
      let content = item.summaryText || '';
      try { content = getConfigPayload({ ...DEFAULT_CONFIG, ...item.config } as QRConfig) || content; } catch { /* keep summary */ }
      rows.push([file, item.name, item.contentType, content, item.folder || '', (item.tags || []).join(';'), new Date(item.createdAt).toISOString()].map(csvCell).join(','));
    }
    onProgress?.(i + 1, items.length);
  }

  folder.file('index.csv', rows.join('\n'));
  const blob = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `makeqr-saved-codes-${new Date().toISOString().slice(0, 10)}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return rows.length - 1;
}
