async function getJsPDF() {
  const { jsPDF } = await import('jspdf');
  return jsPDF;
}

/**
 * Exports a single, professionally formatted presentation PDF with crop marks and scan instructions.
 */
export async function exportSingleQRPDF(
  canvas: HTMLCanvasElement,
  title: string = 'Scan to Connect',
  subtitle: string = 'Point your smartphone camera at the QR code'
) {
  const jsPDF = await getJsPDF();
  // A4 size: 210 x 297 mm
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;

  // Header Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(30, 41, 59); // slate-800
  doc.text(title, pageWidth / 2, 45, { align: 'center' });

  // Subtitle
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(12);
  doc.setTextColor(100, 116, 139); // slate-500
  doc.text(subtitle, pageWidth / 2, 54, { align: 'center' });

  // Add QR Code image
  const imgData = canvas.toDataURL('image/png');
  const qrSize = 110; // mm
  const qrX = (pageWidth - qrSize) / 2;
  const qrY = 70;

  doc.addImage(imgData, 'PNG', qrX, qrY, qrSize, qrSize);

  // Subtle cut border / frame outline
  doc.setDrawColor(226, 232, 240); // slate-200
  doc.setLineWidth(0.4);
  doc.roundedRect(qrX - 8, qrY - 8, qrSize + 16, qrSize + 16, 4, 4, 'S');

  // Corner Crop Marks (for professional printing & cutting)
  const cropLen = 5;
  doc.setDrawColor(148, 163, 184); // slate-400
  doc.setLineWidth(0.3);

  // Top-left crop
  doc.line(qrX - 12, qrY - 8, qrX - 12 - cropLen, qrY - 8);
  doc.line(qrX - 8, qrY - 12, qrX - 8, qrY - 12 - cropLen);

  // Top-right crop
  doc.line(qrX + qrSize + 8, qrY - 12, qrX + qrSize + 8, qrY - 12 - cropLen);
  doc.line(qrX + qrSize + 12, qrY - 8, qrX + qrSize + 12 + cropLen, qrY - 8);

  // Bottom-left crop
  doc.line(qrX - 12, qrY + qrSize + 8, qrX - 12 - cropLen, qrY + qrSize + 8);
  doc.line(qrX - 8, qrY + qrSize + 12, qrX - 8, qrY + qrSize + 12 + cropLen);

  // Bottom-right crop
  doc.line(qrX + qrSize + 12, qrY + qrSize + 8, qrX + qrSize + 12 + cropLen, qrY + qrSize + 8);
  doc.line(qrX + qrSize + 8, qrY + qrSize + 12, qrX + qrSize + 8, qrY + qrSize + 12 + cropLen);

  // Bottom Footer Instruction
  doc.setFontSize(10);
  doc.setTextColor(148, 163, 184);
  doc.text('Created with MakeQR • Compatible with iOS Camera & Android Google Lens', pageWidth / 2, 260, {
    align: 'center',
  });

  doc.save(`makeqr-print-${Date.now()}.pdf`);
}

/**
 * Exports an A4 Multi-Sticker sheet (e.g. 2x3 grid = 6 stickers or 3x4 grid = 12 stickers)
 * Ready for printing on adhesive labels or table tents!
 */
export async function exportMultiStickerSheetPDF(
  canvas: HTMLCanvasElement,
  title: string = 'Scan Me',
  gridType: '2x3' | '3x4' = '2x3'
) {
  const jsPDF = await getJsPDF();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const imgData = canvas.toDataURL('image/png');

  const cols = gridType === '2x3' ? 2 : 3;
  const rows = gridType === '2x3' ? 3 : 4;

  const marginX = 15;
  const marginY = 18;
  const cellWidth = (pageWidth - marginX * 2) / cols;
  const cellHeight = (pageHeight - marginY * 2) / rows;
  const qrSize = Math.min(cellWidth - 16, cellHeight - 24);

  // Header note (outside print zone)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text(`MakeQR Print Sheet (${cols * rows} Stickers) • Cut along dashed guidelines`, marginX, 10);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = marginX + c * cellWidth;
      const y = marginY + r * cellHeight;

      // Dashed boundary guideline
      doc.setDrawColor(203, 213, 225); // slate-300
      doc.setLineDashPattern([2, 2], 0);
      doc.setLineWidth(0.25);
      doc.roundedRect(x + 2, y + 2, cellWidth - 4, cellHeight - 4, 3, 3, 'S');

      // Add QR Image
      const qrX = x + (cellWidth - qrSize) / 2;
      const qrY = y + 8;
      doc.addImage(imgData, 'PNG', qrX, qrY, qrSize, qrSize);

      // Label below QR
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(51, 65, 85);
      doc.text(title, x + cellWidth / 2, qrY + qrSize + 6, { align: 'center' });
    }
  }

  doc.save(`makeqr-stickers-${gridType}-${Date.now()}.pdf`);
}

/**
 * Exports a printable A4 Foldable Table Tent (Standing 2-Sided Display Card)
 * Includes tent ridge peak fold line, dual front/back QR display faces, and base folding tabs.
 */
export async function exportFoldableTableTentPDF(
  canvas: HTMLCanvasElement,
  title: string = 'Scan for Menu & Wi-Fi',
  tableNumber: string = 'Table 04'
) {
  const jsPDF = await getJsPDF();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 210;
  const pageHeight = 297;
  const imgData = canvas.toDataURL('image/png');

  // Page Header outside folding zone
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text('MakeQR Table Tent Print Template • Fold along dashed lines to stand upright on table', pageWidth / 2, 10, {
    align: 'center',
  });

  const tentWidth = 140;
  const tentX = (pageWidth - tentWidth) / 2;

  // Tent Ridge fold at y=148.5 (middle of A4)
  const midY = pageHeight / 2;

  // Outer boundary cut line
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.rect(tentX, 20, tentWidth, 255);

  // Middle Tent Ridge Fold Line
  doc.setDrawColor(99, 102, 241); // indigo
  doc.setLineWidth(0.4);
  doc.setLineDashPattern([3, 2], 0);
  doc.line(tentX, midY, tentX + tentWidth, midY);

  // Label ridge
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(99, 102, 241);
  doc.text('▲ FOLD RIDGE (PEAK) ▲', pageWidth / 2, midY - 2, { align: 'center' });

  // Base fold lines
  const topBaseY = 35;
  const btmBaseY = 260;
  doc.setDrawColor(148, 163, 184);
  doc.line(tentX, topBaseY, tentX + tentWidth, topBaseY);
  doc.text('-- FOLD BASE FLAP 1 --', pageWidth / 2, topBaseY - 2, { align: 'center' });

  doc.line(tentX, btmBaseY, tentX + tentWidth, btmBaseY);
  doc.text('-- FOLD BASE FLAP 2 (INTERLOCK OR TAPE) --', pageWidth / 2, btmBaseY + 5, { align: 'center' });

  // Dual QR Faces
  const qrSize = 58;
  const qrX = (pageWidth - qrSize) / 2;

  // Side A Content
  const sideAY = 45;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(30, 41, 59);
  doc.text(title, pageWidth / 2, sideAY + 6, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`${tableNumber} • Point smartphone camera to scan`, pageWidth / 2, sideAY + 13, { align: 'center' });

  doc.addImage(imgData, 'PNG', qrX, sideAY + 18, qrSize, qrSize);

  // Side B Content
  const sideBY = midY + 12;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(30, 41, 59);
  doc.text(title, pageWidth / 2, sideBY + 6, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`${tableNumber} • Point smartphone camera to scan`, pageWidth / 2, sideBY + 13, { align: 'center' });

  doc.addImage(imgData, 'PNG', qrX, sideBY + 18, qrSize, qrSize);

  // Footnote
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text('Scans cleanly on iOS & Android • Designed with MakeQR', pageWidth / 2, 290, { align: 'center' });

  doc.save(`makeqr-table-tent-${Date.now()}.pdf`);
}

/**
 * A4 print sheet of several different saved QR codes (3 x 4 per page), each with its own label.
 * Adds more pages automatically when there are more than 12.
 */
export async function exportLabelledSheetPDF(
  items: { image: string; label: string }[],
  cols = 3,
  rows = 4,
) {
  if (!items.length) return;
  const jsPDF = await getJsPDF();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = 210;
  const pageHeight = 297;
  const marginX = 12;
  const marginY = 16;
  const cellW = (pageWidth - marginX * 2) / cols;
  const cellH = (pageHeight - marginY * 2) / rows;
  const qr = Math.min(cellW - 12, cellH - 20);
  const perPage = cols * rows;

  items.forEach((it, n) => {
    if (n > 0 && n % perPage === 0) doc.addPage();
    if (n % perPage === 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text('MakeQR print sheet • cut along the dashed lines', marginX, 9);
    }
    const slot = n % perPage;
    const x = marginX + (slot % cols) * cellW;
    const y = marginY + Math.floor(slot / cols) * cellH;
    doc.setDrawColor(203, 213, 225);
    doc.setLineDashPattern([2, 2], 0);
    doc.setLineWidth(0.25);
    doc.roundedRect(x + 1.5, y + 1.5, cellW - 3, cellH - 3, 3, 3, 'S');
    try { doc.addImage(it.image, 'PNG', x + (cellW - qr) / 2, y + 5, qr, qr); } catch { /* skip unreadable image */ }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 65, 85);
    const label = doc.splitTextToSize(it.label || 'Scan me', cellW - 8).slice(0, 2);
    doc.text(label, x + cellW / 2, y + 5 + qr + 5, { align: 'center' });
  });

  doc.save(`makeqr-print-sheet-${Date.now()}.pdf`);
}

/**
 * Print-ready business-card sheet: 8 cards (85 x 55 mm) per A4 page with 3 mm bleed and trim marks,
 * ready for a print shop. QR on the left, title + subtitle on the right.
 * (PDF is RGB: browsers can't write true CMYK, but print shops convert RGB PDFs routinely.)
 */
export async function exportBusinessCardsPDF(
  canvas: HTMLCanvasElement,
  title: string = 'Scan me',
  subtitle: string = '',
  bgHex: string = '#ffffff',
) {
  const jsPDF = await getJsPDF();
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const W = 85, H = 55, BLEED = 3, GAP = 10, COLS = 2, ROWS = 4;
  const x0 = (210 - (COLS * W + (COLS - 1) * GAP)) / 2;
  const y0 = (297 - (ROWS * H + (ROWS - 1) * GAP)) / 2;
  const hex = /^#[0-9a-f]{6}$/i.test(bgHex) ? bgHex : '#ffffff';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const dark = (0.299 * r + 0.587 * g + 0.114 * b) < 140;
  const img = canvas.toDataURL('image/png');
  const qr = 40;

  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const x = x0 + col * (W + GAP), y = y0 + row * (H + GAP);
      doc.setFillColor(r, g, b);
      doc.rect(x - BLEED, y - BLEED, W + 2 * BLEED, H + 2 * BLEED, 'F'); // bleed area
      try { doc.addImage(img, 'PNG', x + 6, y + (H - qr) / 2, qr, qr); } catch { /* skip */ }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(dark ? 255 : 30, dark ? 255 : 41, dark ? 255 : 59);
      const lines = doc.splitTextToSize(title || 'Scan me', W - qr - 18).slice(0, 4);
      doc.text(lines, x + qr + 12, y + H / 2 - (lines.length - 1) * 3, { baseline: 'middle' });
      if (subtitle) {
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8);
        doc.setTextColor(dark ? 200 : 100, dark ? 210 : 116, dark ? 225 : 139);
        doc.text(doc.splitTextToSize(subtitle, W - qr - 18).slice(0, 3), x + qr + 12, y + H / 2 + lines.length * 3.2 + 2);
      }
      // trim marks at the four trim corners, outside the bleed
      doc.setDrawColor(0, 0, 0); doc.setLineWidth(0.15); doc.setLineDashPattern([], 0);
      for (const [cx, cy, sx, sy] of [[x, y, -1, -1], [x + W, y, 1, -1], [x, y + H, -1, 1], [x + W, y + H, 1, 1]] as const) {
        doc.line(cx + sx * 3.5, cy, cx + sx * 6.5, cy);
        doc.line(cx, cy + sy * 3.5, cx, cy + sy * 6.5);
      }
    }
  }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(120, 120, 120);
  doc.text('Business cards 85 x 55 mm · 3 mm bleed · cut on the trim marks', 105, 291, { align: 'center' });
  doc.save(`makeqr-business-cards-${Date.now()}.pdf`);
}
