export interface LinkRow { id: string; title: string; targetUrl: string; contentType: string; scanCount: number }
export interface EditRow { id: string; title: string; destination: string }

const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

export function linksToCsv(links: LinkRow[]): string {
  const head = 'id,title,destination,type,scans';
  return [head, ...links.map((l) => [l.id, l.title, l.targetUrl, l.contentType, l.scanCount].map(q).join(','))].join('\r\n');
}

/** RFC-4180-style parser: quoted fields, escaped quotes, commas and newlines inside quotes, BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', inQ = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
      else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

export function csvToEdits(text: string): { edits: EditRow[]; error?: string } {
  const rows = parseCsv(text);
  if (rows.length < 2) return { edits: [], error: 'The file has no data rows.' };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const iId = head.indexOf('id'), iDest = head.indexOf('destination'), iTitle = head.indexOf('title');
  if (iId < 0 || iDest < 0) return { edits: [], error: 'The CSV needs “id” and “destination” columns. Download the template and edit that.' };
  return { edits: rows.slice(1).map((r) => ({ id: (r[iId] || '').trim(), title: iTitle >= 0 ? (r[iTitle] || '').trim() : '', destination: (r[iDest] || '').trim() })).filter((e) => e.id) };
}

export const downloadText = (name: string, text: string, mime = 'text/csv;charset=utf-8') => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
