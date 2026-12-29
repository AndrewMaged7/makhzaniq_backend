import bidiFactory = require('bidi-js');

const bidi = (bidiFactory as any)();

/**
 * pdfkit places words left to right, whatever the script. These helpers apply the Unicode bidirectional
 * algorithm so Arabic (alone or mixed with Latin text and numbers) can be drawn piece by piece.
 * An Arabic word stays whole so the font can join its letters, and dates stay whole so they read year-month-day.
 */
const ATOM = /[\u0621-\u065F\u066E-\u06D3\u06D5-\u06ED\u06FA-\u06FF\u08A0-\u08FF]+|[0-9]+(?:[-/.:][0-9]+)+|[A-Za-z0-9]+|\s|./gu;

export interface Atom {
  text: string;
  level: number;
}

export function isRtl(text: string): boolean {
  return (bidi.getEmbeddingLevels(text).paragraphs[0]?.level ?? 0) % 2 === 1;
}

/** Splits one paragraph into pieces, in reading order, each with its direction level. */
export function atoms(text: string): Atom[] {
  const { levels } = bidi.getEmbeddingLevels(text);
  return [...text.matchAll(ATOM)].map((m) => ({ text: m[0], level: levels[m.index] }));
}

/** Left-to-right drawing order of one line (rule L2), with brackets mirrored in right-to-left parts. */
export function visualOrder(line: Atom[]): Atom[] {
  const out = line.map((a) => (a.level % 2 && a.text.length === 1 ? { ...a, text: bidi.getMirroredCharacter(a.text) ?? a.text } : a));
  const max = Math.max(0, ...out.map((a) => a.level));
  for (let level = max; level >= 1; level--) {
    for (let i = 0; i < out.length; i++) {
      if (out[i].level < level) continue;
      let j = i;
      while (j < out.length && out[j].level >= level) j++;
      out.splice(i, j - i, ...out.slice(i, j).reverse());
      i = j;
    }
  }
  return out;
}
