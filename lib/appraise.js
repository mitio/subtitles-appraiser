import { decode, isProbablyBinary } from './encoding.js';
import { parseSubtitles, legacyCount, codePointLength } from './parse.js';

export const extOf = (name) => {
  const m = name.toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
};

export const baseName = (path) => path.split('/').pop();

/** Film number: first standalone run of 1-3 digits, e.g. "Final-013-Foo.srt" → "013". */
export function filmNumber(name) {
  const m = baseName(name).match(/(?:^|\D)(\d{1,3})(?!\d)/);
  return m ? m[1] : '';
}

export function filmTitle(name) {
  let stem = baseName(name).split('.')[0];
  const num = filmNumber(name);
  if (num) {
    const i = stem.search(new RegExp(`(?:^|\\D)${num}(?!\\d)`));
    if (i >= 0) stem = stem.slice(i).replace(/^\D?\d+/, '');
  }
  return stem
    .replace(/[\s\-_]+/g, ' ')
    .trim()
    .replace(/(^|\s)(\p{Ll})/gu, (_, sp, c) => sp + c.toUpperCase());
}

async function sha1(bytes) {
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Decode + parse one file. entry: { path, bytes }; path includes folders and archive names.
 * Returns null for files that aren't subtitles.
 */
export async function analyzeFile(entry) {
  const ext = extOf(entry.path);
  if (isProbablyBinary(entry.bytes)) {
    if (ext === 'sub' || ext === 'idx') return { ...meta(entry, ext), format: 'binary', error: 'binary' };
    return null;
  }
  const decoded = decode(entry.bytes);
  const probe = parseSubtitles(decoded.text, ext);
  if (!probe.format) {
    if (ext === 'txt') return null;
    return { ...meta(entry, ext), decoded, format: null, error: 'unrecognized' };
  }
  return {
    ...meta(entry, ext),
    hash: await sha1(entry.bytes),
    decoded,
    format: probe.format,
    legacy: probe.format === 'srt' ? legacyCount(decoded.text) : null,
  };
}

function meta(entry, ext) {
  return {
    id: entry.path,
    path: entry.path,
    name: baseName(entry.path),
    ext,
    size: entry.bytes.length,
    number: filmNumber(entry.path),
    title: filmTitle(entry.path),
  };
}

const ARCHIVE_EXT = /(\.tar)?\.(zip|rar|7z|tar|tgz|gz|bz2|xz|tbz2?|txz)$/i;

function folders(path) {
  const segs = path.split('/').slice(0, -1).map((s) => s.replace(ARCHIVE_EXT, ''));
  return segs.filter((s, i) => i === 0 || s.toLowerCase() !== segs[i - 1].toLowerCase());
}

/**
 * Translator group per file: drop the folders shared by every file, then take the first remaining one.
 * "Ivan.rar/Ivan/x.srt" + "Maria.rar/x.srt" → Ivan, Maria; "all.zip/Ivan/x.srt" + "all.zip/Maria/x.srt" → Ivan, Maria.
 */
export function assignGroups(paths) {
  const lists = paths.map(folders);
  const withDirs = lists.filter((l) => l.length);
  let common = 0;
  if (withDirs.length === lists.length && lists.length) {
    while (lists.every((l) => l.length > common && l[common] === lists[0][common])) common++;
  }
  return lists.map((l) => l[common] ?? l[common - 1] ?? '');
}

export const round = (n, d = 0) => {
  const f = 10 ** d;
  return Math.round((n + Number.EPSILON) * f) / f;
};

/** Count one analyzed file under the given settings. */
export function countFile(a, { stripMarkup }) {
  if (a.error) return { subs: 0, symbols: 0, cues: [], hadMarkup: false, preamble: 0 };
  const parsed = parseSubtitles(a.decoded.text, a.ext, { stripMarkup });
  const symbols = parsed.cues.reduce((n, c) => n + codePointLength(c), 0);
  return { subs: parsed.cues.length, symbols, cues: parsed.cues, hadMarkup: parsed.hadMarkup, preamble: parsed.preamble };
}

/**
 * Build the report.
 * analyses: from analyzeFile; settings: { price, unit, stripMarkup };
 * overrides: Map id → included (user choices; default is "include unless error/duplicate").
 */
export function buildReport(analyses, settings, overrides = new Map()) {
  const { price, unit } = settings;
  const groupOf = new Map(assignGroups(analyses.map((a) => a.path)).map((g, i) => [analyses[i].id, g]));
  const seenHash = new Map();
  const numberCount = new Map();
  for (const a of analyses) if (a.number && !a.error) numberCount.set(a.number, (numberCount.get(a.number) || 0) + 1);

  const rows = analyses.map((a) => {
    const c = countFile(a, settings);
    const warnings = [];
    if (a.error) warnings.push({ code: a.error });
    if (a.decoded?.confidence === 'low') warnings.push({ code: 'encoding' });
    if (!a.error && c.subs === 0) warnings.push({ code: 'empty' });
    if (!a.number && !a.error) warnings.push({ code: 'noNumber' });
    if (a.number && numberCount.get(a.number) > 1) warnings.push({ code: 'dupNumber', number: a.number });
    let duplicateOf = null;
    if (a.hash) {
      if (seenHash.has(a.hash)) {
        duplicateOf = seenHash.get(a.hash);
        warnings.push({ code: 'duplicate', of: duplicateOf.path });
      } else seenHash.set(a.hash, a);
    }
    if (c.hadMarkup) warnings.push({ code: settings.stripMarkup ? 'markupStripped' : 'markupCounted' });
    if (c.preamble) warnings.push({ code: 'preamble', lines: c.preamble });
    if (a.legacy) {
      const raw = settings.stripMarkup ? countFile(a, { stripMarkup: false }) : c;
      if (a.legacy.subs !== raw.subs || a.legacy.symbols !== raw.symbols) {
        warnings.push({ code: 'legacyDiff', subs: a.legacy.subs, symbols: a.legacy.symbols });
      }
    }
    const perSub = c.subs ? c.symbols / c.subs : 0;
    if (perSub > 60) warnings.push({ code: 'longSubs', perSub: round(perSub) });

    const included = overrides.has(a.id) ? overrides.get(a.id) : !a.error && duplicateOf === null;
    return {
      id: a.id,
      group: groupOf.get(a.id),
      number: a.number,
      title: a.title,
      name: a.name,
      path: a.path,
      size: a.size,
      format: a.format,
      encoding: a.decoded?.label ?? '',
      lineEndings: a.decoded?.lineEndings ?? '',
      subs: c.subs,
      symbols: c.symbols,
      perSub: round(perSub),
      units: round(c.symbols / unit),
      price: round((c.symbols * price) / unit, 2),
      included,
      duplicate: duplicateOf !== null,
      warnings,
      cues: c.cues,
      error: a.error || null,
    };
  });

  const sum = (rs) => {
    const t = { files: rs.length, subs: 0, symbols: 0, units: 0, price: 0 };
    for (const r of rs) { t.subs += r.subs; t.symbols += r.symbols; t.units += r.units; t.price += r.price; }
    t.price = round(t.price, 2);
    t.perSub = t.subs ? round(t.symbols / t.subs) : 0;
    return t;
  };

  const includedRows = rows.filter((r) => r.included);
  const groupNames = [...new Set(rows.map((r) => r.group))].sort((a, b) => a.localeCompare(b, 'bg'));
  const groups = groupNames.map((g) => ({ name: g, ...sum(includedRows.filter((r) => r.group === g)) }));
  return { rows, groups, totals: sum(includedRows), settings: { ...settings } };
}

export function sortRows(rows) {
  const num = (r) => (r.number ? parseInt(r.number, 10) : Infinity);
  return [...rows].sort((a, b) =>
    a.group.localeCompare(b.group, 'bg') || num(a) - num(b) || a.name.localeCompare(b.name, 'bg'));
}
