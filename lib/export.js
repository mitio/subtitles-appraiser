import { sortRows } from './appraise.js';
import { warningText } from './i18n.js';

const groupLabel = (t, g) => g || t('noGroup');

export function detailTable(report, t) {
  const { unit } = report.settings;
  const header = [t('group'), t('number'), t('film'), t('file'), t('path'), t('format'), t('encoding'), t('lineEndings'),
    t('size'), t('subs'), t('symbols'), t('perSub'), t('units', { unit }), t('priceCol'), t('notes')];
  const rows = sortRows(report.rows.filter((r) => r.included)).map((r) => [
    groupLabel(t, r.group), r.number, r.title, r.name, r.path, r.format ? t(`fmt.${r.format}`) : '', r.encoding, r.lineEndings,
    r.size, r.subs, r.symbols, r.perSub, r.units, r.price,
    r.warnings.filter((w) => w.code !== 'duplicate').map((w) => warningText(t, w)).join(' '),
  ]);
  return { header, rows };
}

export function summaryTable(report, t) {
  const { unit } = report.settings;
  const header = [t('group'), t('files'), t('subs'), t('symbols'), t('perSub'), t('units', { unit }), t('priceCol')];
  const line = (name, g) => [name, g.files, g.subs, g.symbols, g.perSub, g.units, g.price];
  const rows = report.groups.filter((g) => g.files > 0).map((g) => line(groupLabel(t, g.name), g));
  return { header, rows, total: line(t('total'), report.totals) };
}

const localStamp = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function settingsRows(report, t) {
  const { price, unit, stripMarkup } = report.settings;
  const excluded = report.rows.filter((r) => !r.included).length;
  return [
    [t('price'), price],
    [t('unit'), unit],
    [t('stripMarkup'), stripMarkup ? '✓' : '✗'],
    [t('excludedCount'), excluded],
    [t('generated'), localStamp(new Date())],
  ];
}

function escapeCsv(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const escapeTsv = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');

/** CSV/TSV: details, then the per-translator summary, then settings. */
export function toDelimited(report, t, sep) {
  const esc = sep === ',' ? escapeCsv : escapeTsv;
  const d = detailTable(report, t);
  const s = summaryTable(report, t);
  const lines = [d.header, ...d.rows, [], s.header, ...s.rows, s.total, [], ...settingsRows(report, t)];
  return lines.map((l) => l.map(esc).join(sep)).join('\r\n') + '\r\n';
}

const EUR = '#,##0.00 "€"';

/** XLSX via SheetJS (passed in so this module stays dependency-free). */
export function toXlsx(XLSX, report, t) {
  const wb = XLSX.utils.book_new();

  const s = summaryTable(report, t);
  const summaryAoa = [s.header, ...s.rows, s.total, [], ...settingsRows(report, t), [], [t('method', { unit: report.settings.unit })]];
  const ws1 = XLSX.utils.aoa_to_sheet(summaryAoa);
  ws1['!cols'] = [{ wch: 32 }, { wch: 8 }, { wch: 10 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 12 }];
  formatColumn(XLSX, ws1, 6, 1, s.rows.length + 1, EUR);
  formatColumn(XLSX, ws1, 1, s.rows.length + 3, s.rows.length + 3, '0.00## "€"');
  XLSX.utils.book_append_sheet(wb, ws1, t('sheetSummary'));

  const d = detailTable(report, t);
  const ws2 = XLSX.utils.aoa_to_sheet([d.header, ...d.rows]);
  ws2['!cols'] = [{ wch: 28 }, { wch: 6 }, { wch: 40 }, { wch: 40 }, { wch: 50 }, { wch: 9 }, { wch: 12 }, { wch: 8 },
    { wch: 10 }, { wch: 10 }, { wch: 11 }, { wch: 10 }, { wch: 12 }, { wch: 10 }, { wch: 60 }];
  ws2['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: d.rows.length, c: d.header.length - 1 } }) };
  formatColumn(XLSX, ws2, 13, 1, d.rows.length, EUR);
  XLSX.utils.book_append_sheet(wb, ws2, t('sheetFiles'));

  return XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
}

function formatColumn(XLSX, ws, col, fromRow, toRow, fmt) {
  for (let r = fromRow; r <= toRow; r++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c: col })];
    if (cell && cell.t === 'n') cell.z = fmt;
  }
}
