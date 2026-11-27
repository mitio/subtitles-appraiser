export const SUBTITLE_EXTENSIONS = ['srt', 'vtt', 'ass', 'ssa', 'sub', 'txt'];

const TIMECODE = /^\s*(?:\d{1,2}:)?\d{1,2}:\d{1,2}[,.:]\d{1,3}\s*-->\s*(?:\d{1,2}:)?\d{1,2}:\d{1,2}[,.:]\d{1,3}/;
const PHP_WS = ' \t\n\r\0\x0B';
const BLANK = /^[ \t\v\f\r]*$/;
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/g;
const ASS_OVERRIDE = /\{[^}]*\}/g;

export function phpTrim(s) {
  let a = 0, b = s.length;
  while (a < b && PHP_WS.includes(s[a])) a++;
  while (b > a && PHP_WS.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

export const codePointLength = (s) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

const normalizeNewlines = (text) => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

export function sniffFormat(text, ext) {
  const head = text.slice(0, 4000);
  if (/^\s*WEBVTT/.test(head)) return 'vtt';
  if (/^\s*\[Script Info\]/im.test(head) || /^\s*Dialogue:/m.test(text)) return 'ass';
  if (/^\s*\{\d+\}\{\d*\}/m.test(head)) return 'microdvd';
  if (TIMECODE.test(head) || head.split('\n').some((l) => TIMECODE.test(l))) return 'srt';
  if (ext === 'ass' || ext === 'ssa') return 'ass';
  return null;
}

function stripSrtMarkup(line) {
  return line.replace(HTML_TAG, '').replace(/\{\\[^}]*\}/g, '');
}

function cueResult(lines, stripMarkup, hadMarkup) {
  const parts = [];
  for (const raw of lines) {
    if (BLANK.test(raw)) continue;
    const stripped = stripSrtMarkup(raw);
    if (stripped !== raw) hadMarkup.value = true;
    parts.push(stripMarkup ? stripped : raw);
  }
  return phpTrim(parts.join(''));
}

function parseSrt(text, { stripMarkup }) {
  const lines = normalizeNewlines(text).split('\n');
  const cues = [];
  const hadMarkup = { value: false };
  let current = null;
  let preamble = 0;

  const finish = (beforeNextCue) => {
    if (!current) return;
    const ls = current;
    while (ls.length && BLANK.test(ls[ls.length - 1])) ls.pop();
    // Drop the next cue's index line.
    if (beforeNextCue && ls.length && /^\s*\d+\s*$/.test(ls[ls.length - 1]) && (ls.length === 1 || BLANK.test(ls[ls.length - 2]))) ls.pop();
    cues.push(cueResult(ls, stripMarkup, hadMarkup));
  };

  for (const line of lines) {
    if (TIMECODE.test(line)) {
      finish(true);
      current = [];
    } else if (current) {
      current.push(line);
    } else if (!BLANK.test(line) && !/^\s*\d+\s*$/.test(line)) {
      preamble++;
    }
  }
  finish(false);
  return { cues, hadMarkup: hadMarkup.value, preamble };
}

function parseVtt(text, { stripMarkup }) {
  const lines = normalizeNewlines(text).split('\n');
  const cues = [];
  const hadMarkup = { value: false };
  for (let i = 0; i < lines.length; i++) {
    if (!TIMECODE.test(lines[i])) continue;
    const body = [];
    for (i++; i < lines.length && !BLANK.test(lines[i]); i++) body.push(lines[i]);
    cues.push(cueResult(body, stripMarkup, hadMarkup));
  }
  return { cues, hadMarkup: hadMarkup.value, preamble: 0 };
}

function parseAss(text, { stripMarkup }) {
  const lines = normalizeNewlines(text).split('\n');
  const cues = [];
  let inEvents = false;
  let fields = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  let hadMarkup = false;
  for (const line of lines) {
    const section = line.match(/^\s*\[(.+)\]\s*$/);
    if (section) { inEvents = section[1].toLowerCase() === 'events'; continue; }
    if (!inEvents) continue;
    const fmt = line.match(/^\s*Format\s*:(.*)$/i);
    if (fmt) { fields = fmt[1].split(',').map((f) => f.trim().toLowerCase()); continue; }
    const dlg = line.match(/^\s*Dialogue\s*:(.*)$/i);
    if (!dlg) continue;
    const textIdx = Math.max(fields.indexOf('text'), 0);
    const values = dlg[1].split(',');
    let t = values.slice(textIdx).join(',');
    const stripped = t.replace(ASS_OVERRIDE, '');
    if (stripped !== t) hadMarkup = true;
    t = (stripMarkup ? stripped : t).replace(/\\[Nn]/g, '').replace(/\\h/g, ' ');
    cues.push(phpTrim(t));
  }
  return { cues, hadMarkup, preamble: 0 };
}

function parseMicroDvd(text, { stripMarkup }) {
  const cues = [];
  let hadMarkup = false;
  for (const line of normalizeNewlines(text).split('\n')) {
    const m = line.match(/^\s*\{\d+\}\{\d*\}(.*)$/);
    if (!m) continue;
    let t = m[1];
    const stripped = t.replace(ASS_OVERRIDE, '').replace(HTML_TAG, '');
    if (stripped !== t) hadMarkup = true;
    t = (stripMarkup ? stripped : t).replace(/\|/g, '');
    cues.push(phpTrim(t));
  }
  return { cues, hadMarkup, preamble: 0 };
}

const PARSERS = { srt: parseSrt, vtt: parseVtt, ass: parseAss, microdvd: parseMicroDvd };

/** Returns { format, cues: string[], hadMarkup, preamble } or { format: null } if not a subtitle. */
export function parseSubtitles(text, ext, options = { stripMarkup: true }) {
  const format = sniffFormat(text, ext);
  if (!format) return { format: null, cues: [], hadMarkup: false, preamble: 0 };
  return { format, ...PARSERS[format](text, options) };
}

/** Exact port of the counting in the original count-subs.php (for .srt). */
export function legacyCount(text) {
  const data = normalizeNewlines(phpTrim(text));
  let subs = 0, symbols = 0;
  for (let block of data.split(/\n(?:[ \t\n\v\f\r]*\n)+/)) {
    block = phpTrim(block);
    if (block === '') continue;
    subs++;
    symbols += codePointLength(phpTrim(block.split('\n').slice(2).join('')));
  }
  return { subs, symbols };
}
