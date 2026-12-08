import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ParsedPdfReceiptResult {
  amount: number;
  transactionDate: string;
  billingMonth: string;
  paymentMethod: 'DuitNow QR' | 'Online Transfer' | 'Cash';
  bankRefNo: string;
  payerName: string;
  extractedText: string;
  matchedFields: Array<'amount' | 'bankRefNo' | 'transactionDate'>;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  januari: 1,
  feb: 2,
  february: 2,
  februari: 2,
  mar: 3,
  march: 3,
  mac: 3,
  apr: 4,
  april: 4,
  may: 5,
  mei: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  julai: 7,
  aug: 8,
  august: 8,
  ogos: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  okt: 10,
  oktober: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
  dis: 12,
  disember: 12,
};

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function toISODate(year: number, month: number, day: number): string {
  if (!isValidCalendarDate(year, month, day)) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number | null | undefined): string {
  const safe = typeof bytes === 'number' && Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!match) return null;
    const mime = match[1];
    const binStr = window.atob(match[2]);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i += 1) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

export async function extractPdfTextLayer(arrayBuffer: ArrayBuffer): Promise<string> {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer.slice(0)) });
  const pdf = await loadingTask.promise;
  try {
    const maxPages = Math.min(pdf.numPages, 5);
    const pageTexts: string[] = [];

    for (let pageNum = 1; pageNum <= maxPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      let currentLine = '';
      const lines: string[] = [];
      let lastY: number | null = null;

      for (const item of textContent.items) {
        if (!('str' in item)) continue;
        const str = item.str;
        const y = Array.isArray(item.transform) ? item.transform[5] : null;

        if (lastY !== null && y !== null && Math.abs(y - lastY) > 3.5) {
          if (currentLine.trim()) {
            lines.push(currentLine.trim());
          }
          currentLine = '';
        }

        currentLine += (currentLine && str && !currentLine.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
        if ('hasEOL' in item && item.hasEOL) {
          if (currentLine.trim()) {
            lines.push(currentLine.trim());
          }
          currentLine = '';
        }
        if (y !== null) {
          lastY = y;
        }
      }

      if (currentLine.trim()) {
        lines.push(currentLine.trim());
      }
      pageTexts.push(lines.join('\n'));
    }

    return pageTexts.join('\n').trim();
  } finally {
    await loadingTask.destroy();
  }
}

export async function renderPdfFirstPageToJpegDataUrl(
  arrayBuffer: ArrayBuffer
): Promise<string> {
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer.slice(0)) });
  const pdf = await loadingTask.promise;
  try {
    const page = await pdf.getPage(1);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(1.8, Math.max(0.9, 1000 / Math.max(1, baseViewport.width)));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas context unavailable for PDF preview snapshot.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    return canvas.toDataURL('image/jpeg', 0.72);
  } finally {
    await loadingTask.destroy();
  }
}

function extractAmountFromText(lines: string[]): number {
  const parseNumeric = (raw: string): number => {
    const num = Number.parseFloat(raw.replace(/,/g, ''));
    return Number.isFinite(num) && num > 0 && num <= 50000
      ? Math.round(num * 100) / 100
      : 0;
  };

  // Never extract amounts from balance, fee, tax, or transfer limit lines
  const ignoredLineRegex =
    /(?:available\s*balance|current\s*balance|ledger\s*balance|closing\s*balance|opening\s*balance|ending\s*balance|account\s*balance|baki\s*(?:semasa|tersedia|akaun|lejar)|service\s*fee|processing\s*fee|bank\s*charges|charges|gst|sst|daily\s*limit|transfer\s*limit|limit\b)/i;

  // Strict two-decimal RM/MYR currency pattern (comma-grouped thousands or exact RM/MYR-prefixed 4-5 digit transfer amounts)
  const strictLabeledAmountRegex =
    /(?:total\s*paid|total\s*amount|transaction\s*amount|transfer\s*amount|payment\s*amount|amount\s*paid|jumlah(?:\s*(?:bayaran|pindahan|dibayar))?|amount)\s*[:\-]?\s*(?:RM|MYR)\s*([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]{4,5}\.[0-9]{2})(?!\d)/i;

  const strictCurrencyRegex =
    /\b(?:RM|MYR)\s*([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2})(?!\d)/i;

  const strictLabelOnlyRegex =
    /^(?:total\s*paid|total\s*amount|transaction\s*amount|transfer\s*amount|payment\s*amount|amount\s*paid|jumlah(?:\s*(?:bayaran|pindahan|dibayar))?|amount)(?:\s*\((?:RM|MYR)\))?\s*[:\-]?$/i;

  // 1. Prioritize explicitly labeled transfer/payment amount lines (Maybank2u, CIMB, DuitNow, Bank Islam)
  for (const line of lines) {
    if (ignoredLineRegex.test(line)) continue;
    const m = line.match(strictLabeledAmountRegex);
    if (m?.[1]) {
      const val = parseNumeric(m[1]);
      if (val > 0) return val;
    }
  }

  // 2. Look for a transfer amount label on line i followed by strict RM/MYR two-decimal value on line i+1
  for (let i = 0; i < lines.length; i += 1) {
    if (ignoredLineRegex.test(lines[i])) continue;
    if (strictLabelOnlyRegex.test(lines[i])) {
      const nextLine = lines[i + 1] || '';
      if (!ignoredLineRegex.test(nextLine)) {
        const nextMatch = nextLine.match(
          /^(?:RM|MYR)\s*([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]{4,5}\.[0-9]{2})(?!\d)/i
        );
        if (nextMatch?.[1]) {
          const val = parseNumeric(nextMatch[1]);
          if (val > 0) return val;
        }
      }
    }
  }

  // 3. Fallback: strict RM/MYR two-decimal currency tokens on non-balance, non-fee lines
  for (const line of lines) {
    if (ignoredLineRegex.test(line)) continue;
    const m = line.match(strictCurrencyRegex);
    if (m?.[1]) {
      const val = parseNumeric(m[1]);
      if (val > 0) return val;
    }
  }

  return 0;
}

function extractRefFromText(lines: string[]): string {
  const bannedTokens = new Set([
    'NUMBER',
    'NO',
    'ID',
    'REFERENCE',
    'REF',
    'DATE',
    'TIME',
    'STATUS',
    'SUCCESSFUL',
    'SUCCESS',
    'COMPLETED',
    'DUITNOW',
    'TRANSFER',
    'PAYMENT',
    'ONLINE',
    'MAYBANK2U',
    'CIMB',
    'AMOUNT',
  ]);

  const cleanCandidate = (raw: string): string => {
    const trimmed = raw.trim().replace(/[.,;:]+$/, '');
    if (trimmed.length < 4 || trimmed.length > 48) return '';
    if (!/\d/.test(trimmed)) return '';
    if (bannedTokens.has(trimmed.toUpperCase())) return '';
    return trimmed;
  };

  const refPatterns = [
    /(?:duitnow\s*(?:reference|ref\.?)\s*(?:no\.?|number|id)?)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-_/]{3,42})/i,
    /(?:reference\s*(?:number|no\.?|id)|ref\.?\s*(?:no\.?|number)|transaction\s*(?:id|reference|ref\.?(?:\s*no\.?)?)|m2u\s*ref(?:erence)?|customer\s*ref(?:erence)?|receipt\s*(?:no\.?|number)|fpx\s*transaction\s*id)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-_/]{3,42})/i,
  ];

  for (const pattern of refPatterns) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const match = line.match(pattern);
      if (match?.[1]) {
        const cleaned = cleanCandidate(match[1]);
        if (cleaned) return cleaned;
      }
      // Handle label-only line followed by reference value on next line
      if (
        /^(?:duitnow\s*)?(?:reference\s*(?:number|no\.?|id)|ref\.?\s*(?:no\.?|number)|transaction\s*(?:id|reference|ref\.?)|receipt\s*(?:no\.?|number))\s*[:\-]?$/i.test(
          line
        )
      ) {
        const nextVal = cleanCandidate((lines[i + 1] || '').split(/\s+/)[0] || '');
        if (nextVal) return nextVal;
      }
    }
  }

  return '';
}

function parseDateFromSegment(segment: string): string {
  // 1. YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = segment.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoMatch) {
    const iso = toISODate(
      Number(isoMatch[1]),
      Number(isoMatch[2]),
      Number(isoMatch[3])
    );
    if (iso) return iso;
  }

  // 2. DD MMM YYYY or DD-MMM-YYYY or DD MMMM YYYY (e.g. 02 Dec 2026, 2-Dis-2026)
  const namedMonthMatch = segment.match(
    /\b(\d{1,2})[\s\-/]([A-Za-z]{3,10})[\s\-,/]+(20\d{2})\b/
  );
  if (namedMonthMatch) {
    const day = Number(namedMonthMatch[1]);
    const monthKey = namedMonthMatch[2].toLowerCase();
    const month = MONTH_NAME_MAP[monthKey];
    const year = Number(namedMonthMatch[3]);
    if (month) {
      const iso = toISODate(year, month, day);
      if (iso) return iso;
    }
  }

  // 3. DD/MM/YYYY or DD-MM-YYYY (Malaysian day-first format)
  const dmyMatch = segment.match(/\b(\d{1,2})[-/](\d{1,2})[-/](20\d{2})\b/);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const second = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    const iso = toISODate(year, second, first);
    if (iso) return iso;
  }

  return '';
}

function extractDateFromText(lines: string[], fullText: string): string {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (
      /(?:date|transaction\s*date|transfer\s*date|payment\s*date|value\s*date|tarikh)/i.test(
        line
      )
    ) {
      const sameLine = parseDateFromSegment(line);
      if (sameLine) return sameLine;
      const nextLine = parseDateFromSegment(lines[i + 1] || '');
      if (nextLine) return nextLine;
    }
  }
  return parseDateFromSegment(fullText);
}

export function parseBankPdfReceiptText(rawText: string): ParsedPdfReceiptResult {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const amount = extractAmountFromText(lines);
  const bankRefNo = extractRefFromText(lines);
  const transactionDate = extractDateFromText(lines, rawText);
  const billingMonth = transactionDate ? transactionDate.slice(0, 7) : '';

  const lower = rawText.toLowerCase();
  const paymentMethod: 'DuitNow QR' | 'Online Transfer' | 'Cash' =
    lower.includes('duitnow qr') || lower.includes('qr pay') || lower.includes('qrpay')
      ? 'DuitNow QR'
      : lower.includes('cash') && !lower.includes('transfer')
        ? 'Cash'
        : 'Online Transfer';

  let payerName = '';
  for (const line of lines) {
    const m = line.match(
      /(?:from\s*account\s*holder|sender\s*name|payer\s*name|account\s*holder)\s*[:\-]\s*(.+)$/i
    );
    if (m?.[1] && m[1].trim().length >= 2) {
      payerName = m[1].trim().slice(0, 80);
      break;
    }
  }

  const matchedFields: Array<'amount' | 'bankRefNo' | 'transactionDate'> = [];
  if (amount > 0) matchedFields.push('amount');
  if (bankRefNo) matchedFields.push('bankRefNo');
  if (transactionDate) matchedFields.push('transactionDate');

  return {
    amount,
    transactionDate,
    billingMonth,
    paymentMethod,
    bankRefNo,
    payerName,
    extractedText: rawText,
    matchedFields,
  };
}
