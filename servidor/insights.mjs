// Leituras derivadas do histórico: comparações, gasto por programa, custo por dia e alertas.
import { round6 } from './celesc.mjs';
import { dayStartMs, shiftDate, hourOfStart } from './time.mjs';

const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const LOW_DISK_PCT = 10;
const HIGH_MEMORY_PCT = 92;
// Hora ociosa com download acima disto não conta como desperdício: a máquina estava trabalhando.
const DOWNLOAD_BUSY_GB = 1;

const nf0 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

const PROGRAM_LABELS = {
  steamwebhelper: 'Steam',
  steam: 'Steam (cliente)',
  msedgewebview2: 'Edge WebView',
  msedge: 'Edge',
  chrome: 'Chrome',
  dwm: 'Janelas do Windows',
  system: 'Sistema do Windows',
  explorer: 'Explorador de Arquivos',
  msmpeng: 'Antivírus do Windows',
  clamd: 'Antivírus ClamAV',
  monitorenergia: 'Monitor de energia',
  outros: 'Outros programas'
};

export function programLabel(name) {
  return PROGRAM_LABELS[String(name).toLowerCase()] || String(name);
}

const shortDate = dateKey => `${dateKey.slice(8, 10)}/${dateKey.slice(5, 7)}`;

// Projeção pelo ritmo medido: o que veio antes da primeira medição não entra na média diária.
export function projectMonth({ monthCost, startedAt, now, todayKey }) {
  if (monthCost == null || !startedAt) return { projection: null, since: null };
  const monthStart = dayStartMs(`${todayKey.slice(0, 7)}-01`);
  const [y, m] = todayKey.split('-').map(Number);
  const monthEnd = dayStartMs(m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`);
  const startedMs = new Date(startedAt).getTime();
  const from = Math.max(monthStart, startedMs);
  const since = startedMs > monthStart ? startedAt : null;
  const elapsed = now.getTime() - from;
  // Menos de 6 horas de medição não sustenta uma projeção do mês.
  if (!(elapsed >= 6 * HOUR_MS)) return { projection: null, since };
  return { projection: round6(monthCost + monthCost / elapsed * (monthEnd - now.getTime())), since };
}

function rateOf(tariffMap, date) {
  const rate = Number(tariffMap.get(date)?.final_rate_rspkwh);
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

function sum(rows, pick) {
  let total = 0;
  for (const row of rows) total += Number(pick(row)) || 0;
  return total;
}

function costOf(rows, tariffMap, pick) {
  let total = 0;
  for (const row of rows) {
    const kwh = Number(pick(row)) || 0;
    if (kwh <= 0) continue;
    const rate = rateOf(tariffMap, row.date);
    if (rate == null) return null;
    total += kwh * rate;
  }
  return round6(total);
}

// Consumo do dia até o mesmo horário de agora, com a hora atual proporcional.
function kwhUntil(rows, date, elapsedMs) {
  const start = dayStartMs(date);
  let total = 0;
  for (const row of rows) {
    if (row.date !== date) continue;
    const offset = new Date(row.hour_start).getTime() - start;
    total += (Number(row.energy_kwh) || 0) * Math.min(1, Math.max(0, (elapsedMs - offset) / HOUR_MS));
  }
  return total;
}

function buildCompare(rows, startedKey, todayKey, now) {
  const elapsed = now.getTime() - dayStartMs(todayKey);
  const days = [];
  // O dia em que a medição começou é incompleto e distorceria a média.
  for (let i = 1; i <= 7; i++) {
    const date = shiftDate(todayKey, -i);
    if (!startedKey || date <= startedKey) break;
    days.push(kwhUntil(rows, date, elapsed));
  }
  return {
    yesterday_kwh: days.length ? round6(days[0]) : null,
    average_kwh: days.length ? round6(days.reduce((a, b) => a + b, 0) / days.length) : null,
    average_days: days.length
  };
}

function buildProfile(rows, todayKey) {
  const from = shiftDate(todayKey, -7);
  const acc = Array.from({ length: 24 }, () => [0, 0]);
  for (const row of rows) {
    if (row.date >= todayKey || row.date < from) continue;
    const hour = hourOfStart(row.hour_start);
    const samples = Number(row.samples) || 0;
    if (!acc[hour] || !samples) continue;
    acc[hour][0] += (Number(row.total_w) || 0) * samples;
    acc[hour][1] += samples;
  }
  return acc.map(([weighted, samples]) => samples ? Math.round(weighted / samples * 10) / 10 : null);
}

function buildDaily(rows, tariffMap, startedKey, todayKey) {
  const out = [];
  for (let i = 13; i >= 0; i--) {
    const date = shiftDate(todayKey, -i);
    if (startedKey && date < startedKey) continue;
    const day = rows.filter(row => row.date === date);
    // Os primeiros dias foram medidos antes de existir o registro de ociosidade.
    const withState = day.filter(row => row.state != null).length * 2 > day.length;
    out.push({
      date,
      kwh: round6(sum(day, row => row.energy_kwh)),
      cost: costOf(day, tariffMap, row => row.energy_kwh),
      idle_cost: withState ? costOf(day, tariffMap, row => row.idle_kwh) : null,
      idle_kwh: withState ? round6(sum(day, row => row.idle_kwh)) : null,
      partial: date === startedKey || date === todayKey
    });
  }
  return out;
}

// Rateia a energia medida de CPU e GPU da hora pela participação de cada programa.
function programShares(row, processes) {
  const list = (processes || []).filter(p => p && p.name && Number(p.watts) > 0);
  const total = sum(list, p => p.watts);
  if (!total) return [];
  const measured = ((Number(row.cpu_w) || 0) + (Number(row.gpu_w) || 0)) * (Number(row.samples) || 0) / 3.6e6;
  return list.map(p => ({ name: String(p.name), kwh: measured * Number(p.watts) / total }));
}

function buildConsumers(rows, sharesByHour, tariffMap) {
  const acc = new Map();
  for (const row of rows) {
    const rate = rateOf(tariffMap, row.date);
    for (const share of sharesByHour.get(row.hour_start) || []) {
      const item = acc.get(share.name) || { name: share.name, label: programLabel(share.name), kwh: 0, cost: 0, hours: 0 };
      item.kwh += share.kwh;
      item.cost = rate == null || item.cost == null ? null : item.cost + share.kwh * rate;
      item.hours += (Number(row.samples) || 0) / 3600;
      acc.set(share.name, item);
    }
  }
  return [...acc.values()]
    .sort((a, b) => (a.name === 'Outros') - (b.name === 'Outros') || b.kwh - a.kwh)
    .map(item => ({
      ...item,
      kwh: round6(item.kwh),
      cost: item.cost == null ? null : round6(item.cost),
      hours: Math.round(item.hours * 10) / 10,
      avg_w: item.hours > 0 ? Math.round(item.kwh * 1000 / item.hours * 10) / 10 : null
    }));
}

const isWaste = row => row.state != null && (Number(row.idle_kwh) || 0) > 0 && (Number(row.net_down_gb) || 0) < DOWNLOAD_BUSY_GB;

function buildAlerts({ today, week, sharesByHour, tariffMap, live, diskDays, summary, todayKey, now }) {
  const alerts = [];

  const free = Number(live?.disk_free_gb);
  const total = Number(live?.disk_total_gb);
  if (live?.disk_free_gb != null && total > 0 && free / total * 100 < LOW_DISK_PCT) {
    const before = diskDays.find(d => d.date < todayKey && d.date >= shiftDate(todayKey, -7));
    const drop = before ? Number(before.free_gb) - free : 0;
    alerts.push({
      kind: 'disco', level: 'alto',
      title: `Disco C com ${nf0.format(free)} GB livres`,
      detail: `Restam ${nf0.format(free / total * 100)}% do espaço.` +
        (drop >= 5 ? ` Eram ${nf0.format(before.free_gb)} GB em ${shortDate(before.date)}.` : ' Libere espaço para downloads e atualizações.')
    });
  }

  const idleToday = today.filter(isWaste);
  const idleKwh = sum(idleToday, row => row.idle_kwh);
  if (idleKwh >= 0.1) {
    const cost = costOf(idleToday, tariffMap, row => row.idle_kwh);
    const share = summary.today_kwh > 0 ? idleKwh / summary.today_kwh * 100 : 0;
    const culprit = buildConsumers(idleToday, sharesByHour, tariffMap).find(p => p.name !== 'Outros');
    alerts.push({
      kind: 'ocioso', level: 'medio',
      title: `${cost == null ? nf1.format(idleKwh) + ' kWh' : brl.format(cost)} gastos hoje sem ninguém usar`,
      detail: `${nf0.format(share)}% do consumo do dia.` +
        (culprit && culprit.avg_w >= 10 ? ` Quem mais puxou foi ${culprit.label}, cerca de ${nf0.format(culprit.avg_w)} W.` : '')
    });
  }

  const idleWeek = week.filter(isWaste);
  const firstState = week.find(row => row.state != null);
  if (idleWeek.length && firstState) {
    const days = Math.max(1, (now.getTime() - new Date(firstState.hour_start).getTime()) / DAY_MS);
    const cost = costOf(idleWeek, tariffMap, row => row.idle_kwh);
    const perMonth = cost == null ? null : cost / days * 30;
    if (perMonth != null && perMonth >= 1) {
      alerts.push({
        kind: 'economia', level: 'info',
        title: `Suspender economizaria ${brl.format(perMonth)} por mês`,
        detail: `Conta as horas ociosas dos últimos ${nf0.format(days)} dias, sem as que tinham download em andamento.`
      });
    }
  }

  if (summary.month_projection != null && summary.month_budget != null && summary.month_projection > summary.month_budget) {
    alerts.unshift({
      kind: 'orcamento', level: 'alto',
      title: `Mês deve passar do teto em ${brl.format(summary.month_projection - summary.month_budget)}`,
      detail: `No ritmo medido, o mês fecha em ${brl.format(summary.month_projection)}.`
    });
  }

  const memTotal = Number(live?.memory_total_gb);
  const memPeak = Math.max(0, ...today.map(row => Number(row.ram_max_gb) || 0));
  if (memTotal > 0 && memPeak / memTotal * 100 >= HIGH_MEMORY_PCT) {
    alerts.push({
      kind: 'memoria', level: 'medio',
      title: `Memória chegou a ${nf1.format(memPeak)} GB hoje`,
      detail: `A máquina tem ${nf1.format(memTotal)} GB. Perto do limite, os programas ficam lentos.`
    });
  }
  return alerts;
}

export function buildInsights({ hours, live, tariffMap, processRows, diskDays, summary, startedKey, todayKey, now }) {
  const weekFrom = shiftDate(todayKey, -6);
  const today = hours.filter(row => row.date === todayKey);
  const week = hours.filter(row => row.date >= weekFrom);

  const processesByHour = new Map();
  for (const p of processRows) {
    if (!processesByHour.has(p.hour_start)) processesByHour.set(p.hour_start, []);
    processesByHour.get(p.hour_start).push(p);
  }
  const sharesByHour = new Map();
  for (const row of week) {
    sharesByHour.set(row.hour_start, programShares(row, row.live ? live?.processes : processesByHour.get(row.hour_start)));
  }

  return {
    compare: buildCompare(hours, startedKey, todayKey, now),
    profile: buildProfile(hours, todayKey),
    daily: buildDaily(hours, tariffMap, startedKey, todayKey),
    consumers: {
      today: buildConsumers(today, sharesByHour, tariffMap),
      week: buildConsumers(week, sharesByHour, tariffMap)
    },
    traffic: {
      today_down_gb: round6(sum(today, row => row.net_down_gb)),
      today_up_gb: round6(sum(today, row => row.net_up_gb)),
      week_down_gb: round6(sum(week, row => row.net_down_gb)),
      week_up_gb: round6(sum(week, row => row.net_up_gb))
    },
    alerts: buildAlerts({ today, week, sharesByHour, tariffMap, live, diskDays, summary, todayKey, now })
  };
}
