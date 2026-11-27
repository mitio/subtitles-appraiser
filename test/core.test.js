import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { decode } from '../lib/encoding.js';
import { parseSubtitles, legacyCount, phpTrim } from '../lib/parse.js';
import { analyzeFile, assignGroups, buildReport, filmNumber, filmTitle } from '../lib/appraise.js';
import { toDelimited, toXlsx } from '../lib/export.js';
import { translator } from '../lib/i18n.js';

const enc = new TextEncoder();

// Minimal CP1251 / KOI8-R encoders for Cyrillic test data.
const CYR = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюя';
const KOI8 = [0xe1, 0xe2, 0xf7, 0xe7, 0xe4, 0xe5, 0xf6, 0xfa, 0xe9, 0xea, 0xeb, 0xec, 0xed, 0xee, 0xef, 0xf0, 0xf2, 0xf3, 0xf4, 0xf5, 0xe6, 0xe8, 0xe3, 0xfe, 0xfb, 0xfd, 0xff, 0xf9, 0xf8, 0xfc, 0xe0, 0xf1];
function encodeSingle(s, kind) {
  return Uint8Array.from([...s].map((ch) => {
    const i = CYR.indexOf(ch);
    if (i < 0) return ch.charCodeAt(0);
    if (kind === 'cp1251') return 0xc0 + i;
    return i < 32 ? KOI8[i] : KOI8[i - 32] - 0x20;
  }));
}

const SRT = [
  '1', '00:00:01,000 --> 00:00:02,000', 'Здравей, свят!', 'Как си?', '',
  '2', '00:00:03,000 --> 00:00:04,500', '<i>Добре съм.</i>', '',
  '3', '00:00:05,000 --> 00:00:06,000', 'Чао.  ', '',
].join('\r\n');

test('detects CP1251, KOI8-R, UTF-8 with BOM, UTF-16LE', () => {
  assert.equal(decode(encodeSingle(SRT, 'cp1251')).encoding, 'windows-1251');
  assert.equal(decode(encodeSingle(SRT, 'koi8')).encoding, 'koi8-r');
  assert.equal(decode(encodeSingle(SRT, 'koi8')).text, SRT);

  const bom = decode(Uint8Array.from([0xef, 0xbb, 0xbf, ...enc.encode(SRT)]));
  assert.equal(bom.label, 'UTF-8 BOM');
  assert.equal(bom.text, SRT);
  assert.equal(bom.lineEndings, 'CRLF');

  const u16 = new Uint8Array(2 + SRT.length * 2);
  u16.set([0xff, 0xfe]);
  for (let i = 0; i < SRT.length; i++) { const c = SRT.charCodeAt(i); u16[2 + i * 2] = c & 0xff; u16[3 + i * 2] = c >> 8; }
  assert.equal(decode(u16).text, SRT);
  assert.equal(decode(enc.encode('1\n00:00:01,000 --> 00:00:02,000\nHi\n')).label, 'ASCII');
});

test('SRT count matches the legacy PHP algorithm on well-formed files', () => {
  const p = parseSubtitles(SRT, 'srt', { stripMarkup: false });
  const symbols = p.cues.reduce((n, c) => n + [...c].length, 0);
  assert.deepEqual(legacyCount(SRT), { subs: 3, symbols });
  assert.deepEqual(p.cues, ['Здравей, свят!Как си?', '<i>Добре съм.</i>', 'Чао.']);
  assert.equal(p.hadMarkup, true);
});

test('SRT markup stripping', () => {
  const p = parseSubtitles(SRT.replace('Чао.', '{\\an8}<font color="#fff">Чао.</font>'), 'srt', { stripMarkup: true });
  assert.deepEqual(p.cues, ['Здравей, свят!Как си?', 'Добре съм.', 'Чао.']);
});

test('SRT tolerates blank lines inside a cue and missing index lines', () => {
  const text = '1\n00:00:01,000 --> 00:00:02,000\nРед едно\n\nРед две\n\n00:00:03,000 --> 00:00:04,000\nТри\n\n4\n00:00:05,000 --> 00:00:06,000\n42\n';
  const p = parseSubtitles(text, 'srt');
  assert.deepEqual(p.cues, ['Ред едноРед две', 'Три', '42']);
});

test('VTT, ASS and MicroDVD', () => {
  const vtt = 'WEBVTT\n\nNOTE hello\n\nintro\n00:01.000 --> 00:02.000 align:start\n<v Bob>Здрасти</v>\n\n00:03.000 --> 00:04.000\nОще\n';
  assert.deepEqual(parseSubtitles(vtt, 'vtt').cues, ['Здрасти', 'Още']);

  const ass = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' +
    'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\i1}Едно, две\\Nтри\n' +
    'Comment: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,skip me\n';
  const a = parseSubtitles(ass, 'ass');
  assert.equal(a.format, 'ass');
  assert.deepEqual(a.cues, ['Едно, дветри']);
  assert.deepEqual(parseSubtitles(ass, 'ass', { stripMarkup: false }).cues, ['{\\i1}Едно, дветри']);

  const sub = '{0}{25}{y:i}Първи|ред\n{30}{50}Втори\n';
  assert.deepEqual(parseSubtitles(sub, 'sub').cues, ['Първиред', 'Втори']);
});

test('phpTrim keeps non-ASCII whitespace', () => {
  assert.equal(phpTrim('  x \t\r\n\0\x0b'), '  x');
});

test('film number and title from file names', () => {
  assert.equal(filmNumber('Final-013-A-Thousand-Words.BG.srt'), '013');
  assert.equal(filmNumber('final040primabg.srt'), '040');
  assert.equal(filmNumber('044-4000-From-Home.srt'), '044');
  assert.equal(filmNumber('Michael dillonsubtitles.srt'), '');
  assert.equal(filmTitle('Final 025-Affinita-Elettive.BG.srt'), 'Affinita Elettive');
  assert.equal(filmTitle('032-Elsewhere.bg (1).srt'), 'Elsewhere');
  assert.equal(filmTitle('Michael dillonsubtitles.srt'), 'Michael Dillonsubtitles');
});

test('translator groups from paths', () => {
  assert.deepEqual(assignGroups(['Ivan.rar/Ivan/a.srt', 'Maria.zip/b.srt', 'c.srt']), ['Ivan', 'Maria', '']);
  assert.deepEqual(assignGroups(['all.zip/Ivan/a.srt', 'all.zip/Maria.rar/x/b.srt']), ['Ivan', 'Maria']);
  assert.deepEqual(assignGroups(['BG subs_Ivan.rar/BG subs_Ivan/a.srt', 'BG subs_Ivan.rar/BG subs_Ivan/b.srt']), ['BG subs_Ivan', 'BG subs_Ivan']);
  assert.deepEqual(assignGroups(['2026/Ivan/a.srt', '2026/Maria/b.srt', '2026/c.srt']), ['Ivan', 'Maria', '2026']);
});

test('report: per-file rounding, group totals, duplicates excluded, overrides', async () => {
  const bytes = encodeSingle(SRT, 'cp1251');
  const files = [
    { path: 'Мария.rar/Мария/a/001-Film.srt', bytes },
    { path: 'Мария.rar/Мария/a/002-Other.srt', bytes: enc.encode(SRT.replace('Чао.', 'Довиждане.')) },
    { path: 'Иван/copy-of-001.srt', bytes },
    { path: 'Иван/readme.txt', bytes: enc.encode('hello') },
  ];
  const analyses = (await Promise.all(files.map(analyzeFile))).filter(Boolean);
  assert.equal(analyses.length, 3);

  const settings = { price: 0.28, unit: 72, stripMarkup: true };
  const r = buildReport(analyses, settings);
  const [a, b, dup] = r.rows;
  assert.equal(a.symbols, 35);
  assert.equal(a.price, 0.14);
  assert.equal(b.symbols, 41);
  assert.equal(dup.included, false);
  assert.ok(dup.warnings.some((w) => w.code === 'duplicate'));
  assert.ok(dup.warnings.some((w) => w.code === 'noNumber') === false);
  assert.equal(r.totals.files, 2);
  assert.equal(r.totals.price, 0.3);
  assert.deepEqual(r.groups.map((g) => [g.name, g.files]), [['Иван', 0], ['Мария', 2]]);

  const r2 = buildReport(analyses, settings, new Map([[dup.id, true], [a.id, false]]));
  assert.equal(r2.totals.files, 2);
  assert.deepEqual(r2.groups.map((g) => g.files), [1, 1]);
});

test('exports: CSV, TSV and XLSX', async () => {
  const analyses = [await analyzeFile({ path: 'G, "x".zip/001-Film.srt', bytes: enc.encode(SRT) })];
  const report = buildReport(analyses, { price: 0.28, unit: 72, stripMarkup: true });
  const t = translator('en');
  const csv = toDelimited(report, t, ',');
  assert.match(csv, /^Translator \/ archive,No\.,Film/);
  assert.match(csv, /"G, ""x""",001,Film,001-Film\.srt/);
  const tsv = toDelimited(report, t, '\t');
  assert.equal(tsv.split('\r\n')[1].split('\t')[0], 'G, "x"');

  const ctx = {};
  vm.runInNewContext(fs.readFileSync(new URL('../vendor/sheetjs/xlsx.mini.min.js', import.meta.url), 'utf8'), ctx);
  const { XLSX } = ctx;
  const buf = toXlsx(XLSX, report, t);
  const wb = XLSX.read(buf, { type: 'array' });
  assert.deepEqual([...wb.SheetNames], ['Summary', 'Files']);
  const files = XLSX.utils.sheet_to_json(wb.Sheets.Files, { header: 1 });
  assert.equal(files[1][1], '001');
  assert.equal(files[1][13], 0.14);
});
