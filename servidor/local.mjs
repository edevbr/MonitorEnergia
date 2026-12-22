// Painel sem servidor: o MonitorEnergia.exe entrega as leituras cruas e o navegador faz as contas.
// Com a página fechada, nada disso roda.
import { buildModel, buildLivePayload, buildCsv } from './model.mjs';
import { parseCelescTariffHtml, parseAneelFlagCsv, computeFinalRate, isValidForDate, round6 } from './celesc.mjs';
import { normalizeHour } from './hours.mjs';
import { setTimeZone, dateKeyOf, dateOfStart } from './time.mjs';

export function createLocalStore(raw) {
  // O arquivo é só de acréscimo: a última linha de cada hora é a que vale.
  const records = new Map();
  for (const record of raw.hours || []) {
    try { records.set(normalizeHour(record).hour_start, record); } catch { /* linha incompleta */ }
  }
  const hours = [...records.values()].map(r => normalizeHour(r)).sort((a, b) => a.hour_epoch - b.hour_epoch);
  const config = raw.config || {};
  const tariffs = new Map();
  const months = new Map();

  function officialTariff(date) {
    const month = date.slice(0, 7);
    if (!months.has(month)) {
      let parsed = null;
      try {
        const noon = new Date(`${date}T12:00:00`);
        const flag = parseAneelFlagCsv(raw.tariff_source.csv, noon);
        parsed = {
          ...parseCelescTariffHtml(raw.tariff_source.html, noon),
          flag_level: flag.flag_level,
          flag_value_rspkwh: flag.flag_value_rspkwh,
          flag_competence: flag.competence
        };
        parsed.final_rate_rspkwh = computeFinalRate(parsed, config);
      } catch { /* sem tarifa oficial legível, o painel mostra "sem tarifa" */ }
      months.set(month, parsed);
    }
    const tariff = months.get(month);
    return tariff && isValidForDate(tariff, date) ? { ...tariff, date, origin: 'celesc' } : null;
  }

  function tariff(date) {
    if (!tariffs.has(date)) {
      let row = null;
      if (config.tariff_mode === 'celesc') row = raw.tariff_source ? officialTariff(date) : null;
      else if (config.tariff_rspkwh > 0) row = { date, final_rate_rspkwh: config.tariff_rspkwh, origin: 'fixa' };
      tariffs.set(date, row);
    }
    return tariffs.get(date);
  }

  const daily = new Map();
  const disk = new Map();
  for (const h of hours) {
    daily.set(h.date, (daily.get(h.date) || 0) + h.energy_kwh);
    const source = records.get(h.hour_start);
    if (source.disk_free_gb != null && !disk.has(h.date)) {
      disk.set(h.date, { date: h.date, free_gb: source.disk_free_gb, total_gb: source.disk_total_gb });
    }
  }

  const memo = new Map();
  return {
    memo(key, build) {
      if (!memo.has(key)) memo.set(key, build());
      return memo.get(key);
    },
    config: () => ({
      budget_month: config.budget_month || 0,
      icms_rate: config.icms_rate ?? 17,
      base_w: config.base_w ?? 0,
      consumer_class: 'B1',
      tariff_mode: config.tariff_mode || 'fixa'
    }),
    startedAt: () => raw.started_at || null,
    hours: () => hours,
    tariff,
    tariffs: () => [...new Set([...daily.keys(), dateKeyOf(new Date())])].map(tariff).filter(Boolean),
    dailyCosts: () => [...daily].map(([date, kwh]) => {
      const rate = tariff(date)?.final_rate_rspkwh ?? null;
      return { date, kwh: round6(kwh), tariff_final_rspkwh: rate, cost_brl: rate == null ? null : round6(kwh * rate), tariff_origin: tariff(date)?.origin ?? null };
    }),
    diskDays: () => [...disk.values()],
    processesSince: date => [...records.values()].filter(r => dateOfStart(r.hour_start) >= date)
      .flatMap(r => (r.processes || []).map(p => ({ hour_start: r.hour_start, name: p.name, watts: p.watts }))),
    latestProcesses: () => (hours.length ? records.get(hours[hours.length - 1].hour_start).processes || [] : [])
  };
}

export async function connect() {
  setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  let store, live, series;

  async function refresh() {
    const response = await fetch('/api/raw', { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const raw = await response.json();
    store = createLocalStore(raw);
    live = raw.live;
    series = raw.hour_series;
    return { ...buildModel(store, live), hour_series: series, pc: raw.pc };
  }

  return {
    refresh,
    onLive(message) {
      live = message.live;
      return { ...buildLivePayload(store, live), hour_point: message.hour_point };
    },
    exportCsv(range) {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([buildCsv(store, range, live)], { type: 'text/csv;charset=utf-8' }));
      link.download = 'energia-por-hora.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
  };
}
