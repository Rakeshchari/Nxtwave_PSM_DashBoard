/**
 * Prep guide (Markdown written by the AI) → a Word file with the team's own layout, which Google Drive turns
 * into a Google Doc. Sizes and colours are copied from the team's reference guide.
 */
import { docx, paragraph, table, type Cell, type ParaStyle, type Run } from './docx';

const NAVY = '1F3A5F';
const TEAL = '0F766E';
const GREY = '555F6B';
const AMBER = 'B7791F';
const RED = 'B42318';
const WHITE = 'FFFFFF';
const ROW_TINT = 'F3F6F9';
const LINE = 'CBD5E1';
/** The width of the page inside its margins, in twips. */
const WIDTH = 9638;

type Base = Omit<Run, 'text'>;
const bare = (s: string) => s.replace(/\*\*/g, '');

/** "**bold**", "*italic*" and "`code`" inside a line. */
function runs(text: string, base: Base = {}): Run[] {
  return text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1').split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/g).filter(Boolean).map((part) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return { ...base, text: part.slice(2, -2), bold: true };
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) return { ...base, text: part.slice(1, -1), italic: true };
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) return { ...base, text: part.slice(1, -1) };
    return { ...base, text: part };
  });
}

const para = (text: string, base: Base = {}, style: ParaStyle = {}) => paragraph(runs(text, base), style);
const bullet = (text: string, last: boolean) => para(text, {}, { bullet: true, before: 0, after: last ? 40 : 0 });
const gap = () => paragraph([], { after: 0 });

/** The facts at the top: navy label on the left, tinted detail on the right. */
function factsTable(rows: string[][]) {
  const w = [2382, WIDTH - 2382];
  const pad = { padX: 140, padY: 80, border: LINE };
  return table(rows.map(([label = '', ...rest]): Cell[] => [
    { ...pad, width: w[0], fill: NAVY, paragraphs: [para(bare(label), { size: 20, bold: true, color: WHITE }, { after: 0 })] },
    { ...pad, width: w[1], fill: ROW_TINT, paragraphs: [para(rest.join(' | '), { size: 20 }, { after: 0 })] },
  ]));
}

/** "Topic | What to be able to say": navy header, rows white and tinted in turn. */
function topicTable(rows: string[][]) {
  const cols = Math.max(2, ...rows.map((r) => r.length));
  const first = cols === 2 ? 2900 : Math.floor(WIDTH / cols);
  const widths = Array.from({ length: cols }, (_, i) => (i === 0 ? first : Math.floor((WIDTH - first) / (cols - 1))));
  return table(rows.map((r, n) => widths.map((width, i): Cell => {
    const strong = n === 0 || i === 0;
    return {
      width, fill: n === 0 ? NAVY : n % 2 ? WHITE : ROW_TINT, padX: 110, padY: 60, border: LINE,
      paragraphs: [para(strong ? bare(r[i] ?? '') : r[i] ?? '', { size: 19, bold: strong, color: n === 0 ? WHITE : undefined }, { after: 0 })],
    };
  })));
}

const BOXES: [RegExp, string, string][] = [
  [/start here/i, 'FFF6E5', AMBER],
  [/priority|keep in mind/i, 'FDECEA', RED],
  [/summary/i, 'EEF2F8', NAVY],
];
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const ROW = /^\s*\|.*\|\s*$/;

/** A shaded box with a coloured bar on the left; the first line is its small heading. */
function box(lines: string[]) {
  const [head = '', ...rest] = lines.map((l) => l.trim()).filter(Boolean);
  const label = bare(head);
  const known = label.length < 40 ? BOXES.find(([re]) => re.test(label)) : undefined;
  const fill = known?.[1] ?? 'EEF2F8';
  const color = known?.[2] ?? NAVY;
  const body = (known ? rest : [head, ...rest]).map((l) => {
    const item = l.match(ITEM);
    return item ? bullet(item[1], false) : para(l);
  });
  const title = known ? [para(label.toUpperCase(), { size: 19, bold: true, color })] : [];
  return table([[{ width: WIDTH, fill, padX: 200, padY: 120, leftBar: color, paragraphs: [...title, ...body] }]]);
}

/** "3. Debugging · ASKED IN 5 OF 7 ROUNDS" → number in teal, title in navy, tag in amber, ruled underneath. */
function sectionHeading(text: string, position: number) {
  const m = bare(text).match(/^(?:(\d+)[.)]\s*)?(.*?)(?:\s*(?:·|\|)\s*(.+)|\s+[—–-]\s+((?:HIGHEST|ASKED|RESUME|MOST)[A-Z0-9 -]*))?$/);
  const tag = (m?.[3] ?? m?.[4] ?? '').trim();
  return paragraph([
    { text: `${m?.[1] ?? position}. `, size: 30, bold: true, color: TEAL },
    { text: (m?.[2] ?? bare(text)).trim(), size: 30, bold: true, color: NAVY },
    ...(tag ? [{ text: `   ${tag.toUpperCase()}`, size: 17, bold: true, color: AMBER }] : []),
  ], { keepNext: true, ruleUnder: TEAL, before: 280, after: 80 });
}

/** The pieces of the document, in order. */
export function guideBlocks(markdown: string): string[] {
  const lines = markdown.replace(/\r/g, '').split('\n');
  const out: string[] = [];
  let sections = 0;
  let titled = false;
  let subtitled = false;
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    const heading = l.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const [, hashes, text] = heading;
      if (hashes.length === 1 && !titled) {
        titled = true;
        out.push(para(bare(text), { size: 48, bold: true, color: NAVY }, { after: 0 }));
      } else if (hashes.length === 2 && !subtitled && !sections && !/^\d+[.)]/.test(text)) {
        subtitled = true;
        out.push(para(bare(text), { size: 28, color: GREY }, { after: 40 }));
      } else if (hashes.length <= 2) out.push(sectionHeading(text, ++sections));
      else out.push(para(bare(text), { bold: true, color: NAVY }, { keepNext: true, before: 120, after: 40 }));
      i++;
    } else if (/^\s*>/.test(l)) {
      const inside: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) inside.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push(box(inside), gap());
    } else if (ROW.test(l)) {
      let rows: string[][] = [];
      for (; i < lines.length && ROW.test(lines[i]); i++) {
        if (!/^[\s|:-]+$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
      }
      if (!sections) rows = rows.filter((r) => !/^(item)?$/i.test(bare(r[0] ?? ''))); // the facts table has no header row
      if (rows.length) out.push(sections ? topicTable(rows) : factsTable(rows), gap());
    } else if (ITEM.test(l)) {
      const items: string[] = [];
      for (; i < lines.length && ITEM.test(lines[i]); i++) items.push(lines[i].match(ITEM)![1]);
      items.forEach((t, n) => out.push(bullet(t, n === items.length - 1)));
    } else if (!l.trim() || /^\s*(---+|\*\*\*+|```.*)\s*$/.test(l)) i++;
    else {
      const italic = l.trim().match(/^[*_]([^*_].*?)[*_]$/);
      if (italic) out.push(para(italic[1], { italic: true, color: GREY, ...(sections ? {} : { size: 20 }) }, sections ? {} : { after: 200 }));
      else out.push(para(l.trim()));
      i++;
    }
  }
  return out;
}

export const guideDocx = (markdown: string): Buffer => docx(guideBlocks(markdown).join(''));
