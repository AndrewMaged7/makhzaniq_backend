import ExcelJS from 'exceljs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { env } from '../../config/env';
import { Atom, atoms, isRtl, visualOrder } from './rtl';

const text = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 16).replace('T', ' ') : String(v));
const numeric = (v: unknown) => typeof v === 'object' && v !== null && 'toNumber' in v;

export async function toXlsx(title: string, rows: Record<string, unknown>[]): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(title.slice(0, 31));
  const columns = Object.keys(rows[0] ?? {});
  sheet.columns = columns.map((c) => ({ header: c, key: c, width: 20 }));
  // Strings are written as string cells, never as formulas.
  for (const r of rows) sheet.addRow(columns.map((c) => (numeric(r[c]) ? Number(r[c]) : typeof r[c] === 'number' ? r[c] : text(r[c]))));
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** Bundled font with Arabic and Latin glyphs; PDF_FONT_PATH replaces it. Works from src/ and from dist/. */
const BUNDLED_FONT = ['../../..', '../../../..'].map((up) => join(__dirname, up, 'assets/fonts/DejaVuSans.ttf')).find(existsSync);

/** Wraps one cell into lines that fit `width`, without ever splitting a word unless it is wider than the cell. */
function wrap(doc: PDFKit.PDFDocument, value: string, width: number): Atom[][] {
  const lines: Atom[][] = [];
  for (const paragraph of value.split(/\r?\n/)) {
    let line: Atom[] = [];
    let used = 0;
    let word: Atom[] = [];
    const flush = () => {
      const size = word.reduce((sum, a) => sum + doc.widthOfString(a.text), 0);
      if (line.length && used + size > width) {
        lines.push(line);
        line = [];
        used = 0;
      }
      for (const a of word) {
        const w = doc.widthOfString(a.text);
        if (line.length && used + w > width) {
          lines.push(line);
          line = [];
          used = 0;
        }
        line.push(a);
        used += w;
      }
      word = [];
    };
    for (const a of atoms(paragraph)) {
      if (!/^\s$/.test(a.text)) {
        word.push(a);
        continue;
      }
      flush();
      if (line.length) {
        line.push(a);
        used += doc.widthOfString(a.text);
      }
    }
    flush();
    lines.push(line);
  }
  return lines;
}

/** Draws wrapped lines; a right-to-left cell is aligned to the right. */
function draw(doc: PDFKit.PDFDocument, value: string, lines: Atom[][], x: number, y: number, width: number, lineHeight: number) {
  const rtl = isRtl(value);
  lines.forEach((logical, row) => {
    const line = [...logical];
    while (line.length && /^\s$/.test(line[line.length - 1].text)) line.pop();
    const pieces = visualOrder(line).map((a) => ({ text: a.text, width: doc.widthOfString(a.text) }));
    let at = rtl ? x + width - pieces.reduce((sum, p) => sum + p.width, 0) : x;
    for (const p of pieces) {
      if (p.text.trim()) doc.text(p.text, at, y + row * lineHeight, { lineBreak: false });
      at += p.width;
    }
  });
}

export function toPdf(title: string, rows: Record<string, unknown>[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const font = env.pdfFontPath || BUNDLED_FONT;
    if (font) doc.font(font);
    const columns = Object.keys(rows[0] ?? {});
    const full = doc.page.width - 60;
    const width = full / Math.max(columns.length, 1);
    doc.fontSize(14);
    draw(doc, title, wrap(doc, title, full), 30, 30, full, 18);
    let y = 55;
    const line = (cells: string[]) => {
      doc.fontSize(8);
      const lineHeight = doc.currentLineHeight() + 1;
      // A cell is capped to one page so a very long note cannot run off the sheet.
      const limit = Math.floor((doc.page.height - 70) / lineHeight);
      const wrapped = cells.map((c) => wrap(doc, c, width - 4).slice(0, limit));
      const h = Math.max(1, ...wrapped.map((w) => w.length)) * lineHeight + 4;
      if (y + h > doc.page.height - 30) {
        doc.addPage();
        y = 30;
        doc.fontSize(8);
      }
      cells.forEach((c, i) => draw(doc, c, wrapped[i], 30 + i * width, y, width - 4, lineHeight));
      y += h;
    };
    if (columns.length) line(columns);
    else line(['No data']);
    for (const r of rows) line(columns.map((c) => text(r[c])));
    doc.end();
  });
}
