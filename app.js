import { analyzeFile, buildReport, sortRows } from './lib/appraise.js';
import { collectFromDataTransfer, collectFromFileList } from './lib/collect.js';
import { toDelimited, toXlsx } from './lib/export.js';
import { translator, warningText } from './lib/i18n.js';

const PAGE_SIZE = 50;
const PREVIEW_CUES = 8;
const $ = (id) => document.getElementById(id);

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

const params = new URLSearchParams(location.search);
const state = {
  lang: params.get('lang') || store.get('lang') || 'bg',
  settings: {
    price: parseFloat(params.get('price') ?? store.get('priceEur') ?? '0.15'),
    unit: parseInt(params.get('unit') ?? store.get('unit') ?? '72', 10),
    stripMarkup: (params.get('markup') ?? store.get('markup') ?? 'strip') !== 'count',
  },
  analyses: [],
  skipped: [],
  errors: [],
  overrides: new Map(),
  expanded: new Set(),
  pages: new Map(),
  busy: 0,
  report: null,
};
let t = translator(state.lang);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const locale = () => (state.lang === 'bg' ? 'bg-BG' : 'en-GB');
const int = (n) => new Intl.NumberFormat(locale(), { maximumFractionDigits: 0, useGrouping: 'always' }).format(n);
const money = (n) => new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' }).format(n) + '\u00a0€';
const groupName = (g) => g || t('noGroup');

const groupColors = (groups) => new Map(groups.map((g, i) => [g.name, i % 8]));

/* ---------- input ---------- */

function sinkFor(batch) {
  return {
    entry: (e) => batch.push(e),
    error: (key, p) => state.errors.push(t(key, p)),
  };
}

async function ingest(collect) {
  state.busy++;
  renderStatus();
  const batch = [];
  try {
    await collect(sinkFor(batch));
    const known = new Set(state.analyses.map((a) => a.id));
    for (const entry of batch) {
      const a = await analyzeFile(entry);
      if (!a) { state.skipped.push(entry.path); continue; }
      if (known.has(a.id)) a.id += `#${state.analyses.length}`;
      known.add(a.id);
      state.analyses.push(a);
    }
  } catch (e) {
    state.errors.push(e?.message || String(e));
  } finally {
    state.busy--;
    render();
  }
}

function setupInput() {
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => {
    e.preventDefault();
    drop.classList.add('over');
  }));
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    if (e.dataTransfer) ingest((sink) => collectFromDataTransfer(e.dataTransfer, sink));
  });
  for (const [btn, input] of [['btn-files', 'pick-files'], ['btn-folder', 'pick-folder']]) {
    $(btn).addEventListener('click', () => $(input).click());
    $(input).addEventListener('change', (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      if (files.length) ingest((sink) => collectFromFileList(files, sink));
    });
  }
  $('btn-clear').addEventListener('click', () => {
    Object.assign(state, { analyses: [], skipped: [], errors: [], overrides: new Map(), expanded: new Set(), pages: new Map() });
    render();
  });
}

function setupSettings() {
  const price = $('price'), unit = $('unit'), strip = $('strip');
  price.value = state.settings.price;
  unit.value = state.settings.unit;
  strip.checked = state.settings.stripMarkup;
  const update = () => {
    const p = parseFloat(price.value), u = parseInt(unit.value, 10);
    if (Number.isFinite(p) && p >= 0) { state.settings.price = p; store.set('priceEur', String(p)); }
    if (Number.isFinite(u) && u > 0) { state.settings.unit = u; store.set('unit', String(u)); }
    state.settings.stripMarkup = strip.checked;
    store.set('markup', strip.checked ? 'strip' : 'count');
    renderReport();
  };
  price.addEventListener('input', update);
  unit.addEventListener('input', update);
  strip.addEventListener('change', update);
  $('settings').addEventListener('submit', (e) => e.preventDefault());
  $('lang').addEventListener('click', () => {
    state.lang = state.lang === 'bg' ? 'en' : 'bg';
    store.set('lang', state.lang);
    t = translator(state.lang);
    render();
  });
}

/* ---------- downloads ---------- */

let sheetjs;
const loadSheetJs = () => (sheetjs ??= new Promise((resolve, reject) => {
  const s = Object.assign(document.createElement('script'), { src: 'vendor/sheetjs/xlsx.mini.min.js' });
  s.onload = () => resolve(window.XLSX);
  s.onerror = () => { sheetjs = null; reject(new Error('Could not load the XLSX library.')); };
  document.head.append(s);
}));

async function download(kind) {
  const report = state.report;
  const stamp = new Date().toISOString().slice(0, 10);
  const name = `${state.lang === 'bg' ? 'субтитри' : 'subtitles'}-${stamp}.${kind}`;
  let blob;
  if (kind === 'xlsx') {
    blob = new Blob([toXlsx(await loadSheetJs(), report, t)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  } else {
    const text = toDelimited(report, t, kind === 'csv' ? ',' : '\t');
    blob = new Blob(['﻿', text], { type: kind === 'csv' ? 'text/csv;charset=utf-8' : 'text/tab-separated-values;charset=utf-8' });
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- rendering ---------- */

function renderStatic() {
  document.documentElement.lang = state.lang;
  document.title = t('title');
  document.querySelectorAll('[data-t]').forEach((el) => { el.textContent = t(el.dataset.t); });
  $('lang').textContent = t('lang');
  $('strip-label').title = t('stripMarkupHint');
  $('btn-clear').hidden = state.analyses.length === 0 && state.errors.length === 0;
  $('drop').classList.toggle('compact', state.analyses.length > 0);
}

function renderStatus() {
  const parts = [];
  if (state.busy) parts.push(`<p class="working">${esc(t('working'))}</p>`);
  if (state.errors.length) parts.push(`<ul class="errors">${state.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`);
  $('status').innerHTML = parts.join('');
}

function render() {
  renderStatic();
  renderStatus();
  renderReport();
}

function renderReport() {
  const el = $('report');
  if (!state.analyses.length) {
    state.report = null;
    el.innerHTML = state.skipped.length ? skippedHtml() : '';
    return;
  }
  const report = buildReport(state.analyses, state.settings, state.overrides);
  state.report = report;
  const colors = groupColors(report.groups);
  const { unit } = report.settings;
  const translators = report.groups.filter((g) => g.files > 0).length;

  el.innerHTML = `
    <section class="frame" aria-label="${esc(t('total'))}">
      <p class="subtitle">
        <span class="amount">${money(report.totals.price)}</span>
        <span class="line">${esc(frameLine(report, translators))}</span>
      </p>
    </section>

    <section class="block">
      <div class="block-head">
        <h2>${esc(t('byGroup'))}</h2>
        <div class="downloads">
          <span>${esc(t('download'))}</span>
          <button class="btn" data-dl="xlsx">XLSX</button>
          <button class="btn" data-dl="csv">CSV</button>
          <button class="btn" data-dl="tsv">TSV</button>
        </div>
      </div>
      <div class="scroll"><table class="data summary">
        <thead><tr>
          <th>${esc(t('group'))}</th><th class="n">${esc(t('files'))}</th><th class="n">${esc(t('subs'))}</th>
          <th class="n">${esc(t('symbols'))}</th><th class="n">${esc(t('perSub'))}</th>
          <th class="n">${esc(t('units', { unit }))}</th><th class="n">${esc(t('priceCol'))}</th>
        </tr></thead>
        <tbody>${report.groups.map((g, i) => `
          <tr${g.files ? '' : ' class="muted"'}>
            <td><a class="who" href="#grp-${i}"><i class="dot g${colors.get(g.name)}"></i>${esc(groupName(g.name))}</a></td>
            <td class="n">${int(g.files)}</td><td class="n">${int(g.subs)}</td><td class="n">${int(g.symbols)}</td>
            <td class="n">${int(g.perSub)}</td><td class="n">${int(g.units)}</td><td class="n strong">${money(g.price)}</td>
          </tr>`).join('')}
        </tbody>
        <tfoot><tr>
          <th>${esc(t('total'))}</th><td class="n">${int(report.totals.files)}</td><td class="n">${int(report.totals.subs)}</td>
          <td class="n">${int(report.totals.symbols)}</td><td class="n">${int(report.totals.perSub)}</td>
          <td class="n">${int(report.totals.units)}</td><td class="n strong">${money(report.totals.price)}</td>
        </tr></tfoot>
      </table></div>
    </section>

    <section class="block">
      <h2>${esc(t('details'))}</h2>
      ${report.groups.map((g, i) => groupHtml(g, i, report, colors)).join('')}
    </section>

    ${skippedHtml()}
    <p class="method">${esc(t('method', { unit }))} ${esc(t('stripMarkupHint'))}</p>
  `;
}

const plural = (n, one, many) => `${int(n)} ${n === 1 ? one : many}`;

function frameLine(report, translators) {
  const { totals, settings } = report;
  if (state.lang === 'bg') {
    return `${plural(totals.units, 'единица', 'единици')} по ${settings.unit} знака, ${plural(totals.subs, 'субтитър', 'субтитъра')} в ${plural(totals.files, 'файл', 'файла')} от ${plural(translators, 'преводач', 'преводачи')}`;
  }
  return `${plural(totals.units, 'unit', 'units')} of ${settings.unit} characters, ${plural(totals.subs, 'subtitle', 'subtitles')} in ${plural(totals.files, 'file', 'files')} from ${plural(translators, 'translator', 'translators')}`;
}

function groupHtml(g, index, report, colors) {
  const rows = sortRows(report.rows.filter((r) => r.group === g.name));
  const pages = Math.ceil(rows.length / PAGE_SIZE);
  const page = Math.min(state.pages.get(g.name) || 0, pages - 1);
  const shown = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const c = colors.get(g.name);
  return `
    <div class="group" id="grp-${index}">
      <h3><i class="dot g${c}"></i>${esc(groupName(g.name))}
        <span class="chip">${int(g.files)} ${esc(t('files').toLowerCase())}</span>
        <span class="chip strong">${money(g.price)}</span></h3>
      <div class="scroll"><table class="data files">
        <thead><tr>
          <th class="inc" title="${esc(t('include'))}"><span class="sr">${esc(t('include'))}</span></th>
          <th class="n">${esc(t('number'))}</th><th>${esc(t('film'))}</th><th>${esc(t('encoding'))}</th>
          <th class="n">${esc(t('subs'))}</th><th class="n">${esc(t('symbols'))}</th><th class="n">${esc(t('perSub'))}</th>
          <th class="n">${esc(t('units', { unit: report.settings.unit }))}</th><th class="n">${esc(t('priceCol'))}</th><th>${esc(t('notes'))}</th>
        </tr></thead>
        <tbody>${shown.map(rowHtml).join('')}</tbody>
      </table></div>
      ${pages > 1 ? `<div class="pager">${Array.from({ length: pages }, (_, i) =>
        `<button class="btn${i === page ? ' current' : ''}" data-page="${i}" data-group="${esc(g.name)}">${i + 1}</button>`).join('')}</div>` : ''}
    </div>`;
}

const SEVERE = new Set(['binary', 'unrecognized', 'empty', 'encoding', 'duplicate', 'dupNumber', 'longSubs', 'legacyDiff']);

function rowHtml(r) {
  const open = state.expanded.has(r.id);
  const severe = r.warnings.filter((w) => SEVERE.has(w.code)).length;
  const notes = r.warnings.length;
  return `
    <tr class="${r.included ? '' : 'excluded'}${open ? ' open' : ''}" data-id="${esc(r.id)}">
      <td class="inc"><input type="checkbox" data-include ${r.included ? 'checked' : ''} ${r.error ? 'disabled' : ''} aria-label="${esc(t('include'))}: ${esc(r.name)}"></td>
      <td class="n num">${esc(r.number || '—')}</td>
      <td class="film"><button class="link" data-expand aria-expanded="${open}">${esc(r.title || r.name)}</button><small>${esc(r.name)}</small></td>
      <td><span class="enc">${esc(r.encoding || '—')}</span></td>
      <td class="n">${int(r.subs)}</td><td class="n">${int(r.symbols)}</td><td class="n">${int(r.perSub)}</td>
      <td class="n">${int(r.units)}</td><td class="n strong">${money(r.price)}</td>
      <td>${notes ? `<button class="note${severe ? ' warn' : ''}" data-expand>${notes}</button>` : ''}</td>
    </tr>
    ${open ? `<tr class="detail"><td></td><td colspan="9">${detailHtml(r)}</td></tr>` : ''}`;
}

function detailHtml(r) {
  const facts = [
    [t('path'), r.path],
    [t('format'), r.format ? t(`fmt.${r.format}`) : '—'],
    [t('encoding'), r.encoding || '—'],
    [t('lineEndings'), r.lineEndings || '—'],
    [t('size'), int(r.size)],
  ];
  return `
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    ${r.warnings.length ? `<ul class="warnings">${r.warnings.map((w) => `<li class="${SEVERE.has(w.code) ? 'warn' : ''}">${esc(warningText(t, w))}</li>`).join('')}</ul>` : ''}
    ${r.cues.length ? `<p class="preview-title">${esc(t('preview'))}</p>
    <ol class="preview">${r.cues.slice(0, PREVIEW_CUES).map((c) => `<li><span>${esc(c)}</span><b>${int([...c].length)}</b></li>`).join('')}</ol>` : ''}`;
}

function skippedHtml() {
  if (!state.skipped.length) return '';
  return `<details class="skipped"><summary>${esc(t('ignored', { n: state.skipped.length }))}</summary>
    <p>${esc(t('ignoredHint'))}</p><ul>${state.skipped.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></details>`;
}

function setupReportEvents() {
  $('report').addEventListener('click', (e) => {
    const dl = e.target.closest('[data-dl]');
    if (dl) return download(dl.dataset.dl);
    const pageBtn = e.target.closest('[data-page]');
    if (pageBtn) {
      state.pages.set(pageBtn.dataset.group, Number(pageBtn.dataset.page));
      return renderReport();
    }
    const expand = e.target.closest('[data-expand]');
    if (expand) {
      const id = expand.closest('tr').dataset.id;
      state.expanded.has(id) ? state.expanded.delete(id) : state.expanded.add(id);
      return renderReport();
    }
  });
  $('report').addEventListener('change', (e) => {
    if (!e.target.matches('[data-include]')) return;
    state.overrides.set(e.target.closest('tr').dataset.id, e.target.checked);
    renderReport();
  });
}

setupSettings();
setupInput();
setupReportEvents();
render();
