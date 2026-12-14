/**
 * Pre-shapes Arabic text into visual LTR order using Presentation Forms-B for Satori (`next/og`).
 *
 * Satori's bundled `opentype.js` cannot execute Noto Sans Arabic's GSUB/GPOS tables (and crashes on
 * `lookupType: 5, substFormat: 3`), measures words one grapheme at a time using isolated widths, and
 * does not reorder RTL runs visually. Pre-shaping letters (`U+0621..U+064A` + `U+0640`) into
 * Presentation Forms-B (`U+FE80..U+FEFC`, including Lam-Alef ligatures `U+FEF5..U+FEFC`) and
 * reversing RTL segments into visual LTR order keeps glyph connections, diacritics, BiDi runs, and
 * Yoga layout widths aligned.
 */

// Tuple layout per letter:
// - 1 entry:  [isolated] (non-joining)
// - 2 entries: [isolated, final] (right-joining)
// - 4 entries: [isolated, final, initial, medial] (dual-joining)
type ArabicFormTuple =
  | readonly [number]
  | readonly [number, number]
  | readonly [number, number, number, number];

const ARABIC_FORMS: ReadonlyMap<number, ArabicFormTuple> = new Map([
  [0x0621, [0xfe80]], // HAMZA
  [0x0622, [0xfe81, 0xfe82]], // ALEF WITH MADDA ABOVE
  [0x0623, [0xfe83, 0xfe84]], // ALEF WITH HAMZA ABOVE
  [0x0624, [0xfe85, 0xfe86]], // WAW WITH HAMZA ABOVE
  [0x0625, [0xfe87, 0xfe88]], // ALEF WITH HAMZA BELOW
  [0x0626, [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c]], // YEH WITH HAMZA ABOVE
  [0x0627, [0xfe8d, 0xfe8e]], // ALEF
  [0x0628, [0xfe8f, 0xfe90, 0xfe91, 0xfe92]], // BEH
  [0x0629, [0xfe93, 0xfe94]], // TEH MARBUTA
  [0x062a, [0xfe95, 0xfe96, 0xfe97, 0xfe98]], // TEH
  [0x062b, [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c]], // THEH
  [0x062c, [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0]], // JEEM
  [0x062d, [0xfea1, 0xfea2, 0xfea3, 0xfea4]], // HAH
  [0x062e, [0xfea5, 0xfea6, 0xfea7, 0xfea8]], // KHAH
  [0x062f, [0xfea9, 0xfeaa]], // DAL
  [0x0630, [0xfeab, 0xfeac]], // THAL
  [0x0631, [0xfead, 0xfeae]], // REH
  [0x0632, [0xfeaf, 0xfeb0]], // ZAIN
  [0x0633, [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4]], // SEEN
  [0x0634, [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8]], // SHEEN
  [0x0635, [0xfeb9, 0xfeba, 0xfebb, 0xfebc]], // SAD
  [0x0636, [0xfebd, 0xfebe, 0xfebf, 0xfec0]], // DAD
  [0x0637, [0xfec1, 0xfec2, 0xfec3, 0xfec4]], // TAH
  [0x0638, [0xfec5, 0xfec6, 0xfec7, 0xfec8]], // ZAH
  [0x0639, [0xfec9, 0xfeca, 0xfecb, 0xfecc]], // AIN
  [0x063a, [0xfecd, 0xfece, 0xfecf, 0xfed0]], // GHAIN
  [0x0640, [0x0640, 0x0640, 0x0640, 0x0640]], // TATWEEL (join-causing)
  [0x0641, [0xfed1, 0xfed2, 0xfed3, 0xfed4]], // FEH
  [0x0642, [0xfed5, 0xfed6, 0xfed7, 0xfed8]], // QAF
  [0x0643, [0xfed9, 0xfeda, 0xfedb, 0xfedc]], // KAF
  [0x0644, [0xfedd, 0xfede, 0xfedf, 0xfee0]], // LAM
  [0x0645, [0xfee1, 0xfee2, 0xfee3, 0xfee4]], // MEEM
  [0x0646, [0xfee5, 0xfee6, 0xfee7, 0xfee8]], // NOON
  [0x0647, [0xfee9, 0xfeea, 0xfeeb, 0xfeec]], // HEH
  [0x0648, [0xfeed, 0xfeee]], // WAW
  [0x0649, [0xfeef, 0xfef0]], // ALEF MAKSURA
  [0x064a, [0xfef1, 0xfef2, 0xfef3, 0xfef4]], // YEH
]);

const ARABIC_LAM = 0x0644;

// [isolated, final] Lam-Alef ligatures in Presentation Forms-B.
const LAM_ALEF_LIGATURES: ReadonlyMap<number, readonly [number, number]> = new Map([
  [0x0622, [0xfef5, 0xfef6]], // LAM + ALEF WITH MADDA ABOVE
  [0x0623, [0xfef7, 0xfef8]], // LAM + ALEF WITH HAMZA ABOVE
  [0x0625, [0xfef9, 0xfefa]], // LAM + ALEF WITH HAMZA BELOW
  [0x0627, [0xfefb, 0xfefc]], // LAM + ALEF
]);

const MIRRORED_BRACKETS: Readonly<Record<string, string>> = {
  "(": ")",
  ")": "(",
  "[": "]",
  "]": "[",
  "{": "}",
  "}": "{",
};

const LTR_WORD = "[A-Za-z0-9\\u0660-\\u0669]+(?:[._/-][A-Za-z0-9\\u0660-\\u0669]+)*";
const LTR_RUN_PATTERN = new RegExp(`${LTR_WORD}(?:\\s+${LTR_WORD})*`, "gu");

type LogicalGlyph = {
  codePoint: number;
  raw: string;
  marks: string[];
};

function isTransparentMark(codePoint: number): boolean {
  return (codePoint >= 0x064b && codePoint <= 0x065f) || codePoint === 0x0670;
}

function joinsRight(codePoint: number): boolean {
  const forms = ARABIC_FORMS.get(codePoint);
  return forms !== undefined && forms.length >= 2;
}

function joinsLeft(codePoint: number): boolean {
  const forms = ARABIC_FORMS.get(codePoint);
  return forms !== undefined && forms.length === 4;
}

function shapeNonLtrSegment(segment: string): string {
  const glyphs: LogicalGlyph[] = [];
  for (const char of segment) {
    const codePoint = char.codePointAt(0);
    if (codePoint === undefined) continue;
    if (isTransparentMark(codePoint) && glyphs.length > 0) {
      glyphs[glyphs.length - 1].marks.push(char);
    } else {
      glyphs.push({ codePoint, raw: char, marks: [] });
    }
  }

  const shapedClusters: string[] = [];
  for (let i = 0; i < glyphs.length; i += 1) {
    const current = glyphs[i];
    const prevJoinsLeft = i > 0 && joinsLeft(glyphs[i - 1].codePoint);

    if (current.codePoint === ARABIC_LAM && i + 1 < glyphs.length) {
      const next = glyphs[i + 1];
      const ligature = LAM_ALEF_LIGATURES.get(next.codePoint);
      if (ligature) {
        const shapedBase = String.fromCodePoint(prevJoinsLeft ? ligature[1] : ligature[0]);
        const marks = [...current.marks, ...next.marks].join("");
        // Place zero-width combining marks before their base glyph in visual LTR order so positive
        // LSB diacritics align over the base letter instead of advancing onto the next glyph.
        shapedClusters.push(`${marks}${shapedBase}`);
        i += 1;
        continue;
      }
    }

    const forms = ARABIC_FORMS.get(current.codePoint);
    if (forms) {
      const connectPrev = prevJoinsLeft && forms.length >= 2;
      const connectNext =
        i + 1 < glyphs.length && joinsRight(glyphs[i + 1].codePoint) && forms.length === 4;
      let shapedCodePoint = forms[0];
      if (forms.length === 4) {
        if (connectPrev && connectNext) {
          shapedCodePoint = forms[3];
        } else if (connectPrev) {
          shapedCodePoint = forms[1];
        } else if (connectNext) {
          shapedCodePoint = forms[2];
        }
      } else if (forms.length === 2 && connectPrev) {
        shapedCodePoint = forms[1];
      }
      shapedClusters.push(`${current.marks.join("")}${String.fromCodePoint(shapedCodePoint)}`);
      continue;
    }

    const mirrored = MIRRORED_BRACKETS[current.raw] ?? current.raw;
    shapedClusters.push(`${current.marks.join("")}${mirrored}`);
  }

  return shapedClusters.reverse().join("");
}

function shapeSingleRtlLine(line: string): string {
  if (!line) return line;

  const visualTokens: string[] = [];
  let cursor = 0;

  for (const match of line.matchAll(LTR_RUN_PATTERN)) {
    const start = match.index;
    if (start === undefined) continue;
    if (start > cursor) {
      visualTokens.push(shapeNonLtrSegment(line.slice(cursor, start)));
    }
    visualTokens.push(match[0]);
    cursor = start + match[0].length;
  }

  if (cursor < line.length) {
    visualTokens.push(shapeNonLtrSegment(line.slice(cursor)));
  }

  return visualTokens.reverse().join("");
}

export function shapeRtlLineForSatori(line: string): string {
  if (!line.includes("\n")) return shapeSingleRtlLine(line);
  return line.split("\n").map(shapeSingleRtlLine).join("\n");
}
