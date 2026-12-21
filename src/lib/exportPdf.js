import { jsPDF } from 'jspdf';

const MARGIN = 48;
const CHECKBOX = 14;
const ROW_LINE_HEIGHT = 18;
const ROW_GAP = 8;

// A readable file name derived from the title: letters, numbers and spaces
// (turned into underscores) only, so it's safe on every filesystem.
const filenameFor = (title) => {
  const slug = title
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
  return `${slug || 'list'}.pdf`;
};

// Builds a one-page-or-more checklist: a title, how many items, then one row
// per item with an empty square to tick by hand while shopping.
function buildListPdf(title, items) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const textWidth = pageWidth - MARGIN * 2 - CHECKBOX - 12;

  let y = MARGIN;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(20, 20, 20);
  const titleLines = doc.splitTextToSize(title, pageWidth - MARGIN * 2);
  titleLines.forEach((line) => {
    doc.text(line, MARGIN, y);
    y += 24;
  });

  y += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(130, 130, 130);
  doc.text(`${items.length} ${items.length === 1 ? 'item' : 'items'}`, MARGIN, y);
  y += 26;

  doc.setFontSize(13);
  doc.setTextColor(20, 20, 20);

  items.forEach((item) => {
    const label = item.quantity > 1 ? `${item.name} (x${item.quantity})` : item.name;
    const lines = doc.splitTextToSize(label, textWidth);
    const rowHeight = Math.max(CHECKBOX, lines.length * ROW_LINE_HEIGHT);

    if (y + rowHeight > pageHeight - MARGIN) {
      doc.addPage();
      y = MARGIN;
    }

    doc.setLineWidth(1.2);
    doc.rect(MARGIN, y - CHECKBOX + 5, CHECKBOX, CHECKBOX);

    lines.forEach((line, index) => {
      doc.text(line, MARGIN + CHECKBOX + 12, y + index * ROW_LINE_HEIGHT);
    });

    y += rowHeight + ROW_GAP;
  });

  return { doc, filename: filenameFor(title) };
}

/**
 * Generates the PDF client-side and hands it off: the device's share sheet
 * when the browser can share a file (one tap to send it from a phone),
 * otherwise a plain download link. Resolves `true` once the file has
 * actually been handed off, `false` if the user dismissed the share sheet
 * without sending it (so the caller can leave its dialog open rather than
 * treat a cancelled share as done).
 */
export async function exportListPdf(title, items) {
  const { doc, filename } = buildListPdf(title, items);
  const blob = doc.output('blob');
  const file = new File([blob], filename, { type: 'application/pdf' });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      // `canShare` saying yes is no guarantee `share` ever settles: some
      // browsers report support but have no working share target behind it,
      // which otherwise leaves the caller (and its "busy" button) hanging
      // forever with no error. A share that's really happening resolves or
      // rejects in well under this.
      await Promise.race([
        navigator.share({ files: [file], title }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('share-timeout')), 15_000)),
      ]);
      return true;
    } catch (err) {
      if (err?.name === 'AbortError') return false; // the user dismissed the share sheet
      // Sharing itself failed or never settled: fall through to a plain download.
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}
