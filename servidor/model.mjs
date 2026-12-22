// Monta o que o painel mostra. Não conhece banco nem servidor: recebe um "store" (db.mjs ou local.mjs).
import { round6 } from './celesc.mjs';
import { buildInsights, projectMonth } from './insights.mjs';
import { numOrNull } from './hours.mjs';
import { localParts, localIso, dateKeyOf, dayStartMs, shiftDate, dateOfStart, hourOfStart } from './time.mjs';

const nf1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const hourLabel = hourStart => hourStart.slice(11, 13) + ':00';

export function tariffToApi(row) {
  if (!row) return null;
  return {
    date: row.date,
    base_rate_rspkwh: numOrNull(row.base_rate_rspkwh),
    pis_pct: numOrNull(row.pis_pct),
    cofins_pct: numOrNull(row.cofins_pct),
    icms_pct: numOrNull(row.icms_pct),
    flag_level: row.flag_level,
    flag_value_rsp100kwh: numOrNull(row.flag_value_rsp100kwh),
    flag_value_rspkwh: numOrNull(row.flag_value_rspkwh),
    flag_competence: row.flag_competence,
    final_rate_rspkwh: numOrNull(row.final_rate_rspkwh),
    resolution: row.resolution,
    valid_from: row.valid_from,
    valid_to: row.valid_to,
    tax_reference: row.tax_reference,
    source_url: row.source_url,
    flag_url: row.flag_url,
    fetched_at: row.fetched_at,
    origin: row.origin
  };
}

export function buildModel(store, live, ctx = {}) {
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  const todayKey = dateKeyOf(now);
  const cfg = store.config();
  const dailyRows = store.memo('daily', () => store.dailyCosts());
  const tariffMap = store.memo('tariffs', () => new Map(store.tariffs().map(t => [t.date, t])));
  const tariffToday = store.tariff(todayKey);

  const closedHours = store.memo('hours', () => store.hours().map(row => {
    const tariff = tariffMap.get(row.date);
    const rate = tariff ? numOrNull(tariff.final_rate_rspkwh) : null;
    const energy = numOrNull(row.energy_kwh) ?? 0;
    return {
      hour_start: row.hour_start,
      hour_epoch: row.hour_epoch,
      date: row.date,
      samples: row.samples,
      partial: !!row.partial,
      cpu_w: numOrNull(row.cpu_w),
      gpu_w: numOrNull(row.gpu_w),
      base_w: numOrNull(row.base_w),
      total_w: numOrNull(row.total_w),
      energy_kwh: energy,
      min_w: numOrNull(row.min_w),
      max_w: numOrNull(row.max_w),
      ram_gb: numOrNull(row.memory_avg_gb),
      ram_max_gb: numOrNull(row.memory_max_gb),
      net_down_gb: numOrNull(row.net_down_gb),
      net_up_gb: numOrNull(row.net_up_gb),
      disk_read_gb: numOrNull(row.disk_read_gb),
      disk_write_gb: numOrNull(row.disk_write_gb),
      gpu_util_pct: numOrNull(row.gpu_util_pct),
      gpu_vram_gb: numOrNull(row.gpu_vram_gb),
      gpu_temp_c: numOrNull(row.gpu_temp_c),
      gpu_fan_pct: numOrNull(row.gpu_fan_pct),
      active_seconds: row.active_seconds,
      idle_seconds: row.idle_seconds,
      unknown_seconds: row.unknown_seconds,
      active_kwh: numOrNull(row.active_kwh) ?? 0,
      idle_kwh: numOrNull(row.idle_kwh) ?? 0,
      unknown_kwh: numOrNull(row.unknown_kwh) ?? 0,
      state: row.state,
      source: row.source,
      saved_at: row.saved_at,
      updated_at: row.updated_at,
      cost_brl: rate != null ? round6(energy * rate) : null,
      live: false
    };
  }));

  const nowParts = localParts(now);
  const liveIsCurrent = !!(
    live && Number(live.samples_this_hour) > 0 && live.hour_start &&
    !closedHours.some(h => h.hour_start === live.hour_start) &&
    dateOfStart(live.hour_start) === todayKey &&
    hourOfStart(live.hour_start) === nowParts.hour
  );
  const liveEnergy = liveIsCurrent ? (numOrNull(live.energy_kwh_this_hour) ?? 0) : 0;
  const liveSamples = liveIsCurrent ? (Number(live.samples_this_hour) || 0) : 0;
  const liveAvgTotal = liveIsCurrent ? numOrNull(live.avg_total_w) : null;
  const liveAvgCpu = liveIsCurrent ? numOrNull(live.avg_cpu_w) : null;
  const liveAvgGpu = liveIsCurrent ? numOrNull(live.avg_gpu_w) : null;
  const liveAvgBase = liveIsCurrent ? numOrNull(live.avg_base_w) : null;
  const liveCost = liveIsCurrent && tariffToday && Number.isFinite(Number(tariffToday.final_rate_rspkwh))
    ? round6(liveEnergy * Number(tariffToday.final_rate_rspkwh)) : null;

  const liveHour = liveIsCurrent ? {
    t: new Date(live.hour_start),
    hour_start: live.hour_start,
    date: todayKey,
    idle_kwh: numOrNull(live.idle_kwh) ?? 0,
    samples: liveSamples,
    partial: true,
    cpu_w: liveAvgCpu,
    gpu_w: liveAvgGpu,
    base_w: liveAvgBase == null ? cfg.base_w : liveAvgBase,
    total_w: liveAvgTotal == null ? 0 : liveAvgTotal,
    energy_kwh: liveEnergy,
    max_w: numOrNull(live.max_w) ?? numOrNull(live.now_total_w),
    ram_gb: numOrNull(live.avg_ram_gb),
    ram_max_gb: numOrNull(live.max_ram_gb),
    net_down_gb: numOrNull(live.net_down_gb_hour),
    net_up_gb: numOrNull(live.net_up_gb_hour),
    state: live.state || null,
    live: true,
    cost_brl: liveCost
  } : null;

  const allHours = liveHour ? closedHours.concat([liveHour]) : closedHours.slice();

  // Totais por hora fechada + hora em curso.
  let closedSamples = 0, closedKwh = 0, closedWeighted = 0, liveWeighted = 0;
  for (const h of closedHours) {
    closedSamples += Number(h.samples) || 0;
    closedKwh += Number(h.energy_kwh) || 0;
    closedWeighted += (Number(h.total_w) || 0) * (Number(h.samples) || 0);
  }
  if (liveHour) liveWeighted = (Number(liveHour.total_w) || 0) * liveSamples;
  const allSamples = closedSamples + liveSamples;
  const allKwh = closedKwh + liveEnergy;
  const allAvgW = allSamples > 0 ? (closedWeighted + liveWeighted) / allSamples : null;
  const startedAt = store.startedAt() || (closedHours.length ? closedHours[0].hour_start : null);

  // Horas sem coleta (horas inteiras anteriores a hora atual sem registro fechado).
  let missingHours = 0;
  if (startedAt) {
    const floorHourMs = p => dayStartMs(p.dateKey) + p.hour * 3600000;
    const startMs = floorHourMs(localParts(new Date(startedAt)));
    const curMs = floorHourMs(nowParts);
    const elapsedComplete = Math.max(0, (curMs - startMs) / 3600000);
    missingHours = Math.max(0, elapsedComplete - closedSamples / 3600);
  }

  // Estatisticas de hoje (horas fechadas de hoje + hora em curso).
  const todayRows = allHours.filter(h => h.date === todayKey);
  let todayKwh = 0, todaySamples = 0, todayWeighted = 0, topHour = null, instantPeak = null;
  for (const h of todayRows) {
    todayKwh += Number(h.energy_kwh) || 0;
    const s = Number(h.samples) || 0;
    todaySamples += s;
    todayWeighted += (Number(h.total_w) || 0) * s;
    if (!topHour || (Number(h.total_w) || 0) > (Number(topHour.total_w) || 0)) topHour = h;
    if (h.max_w != null && (!instantPeak || h.max_w > instantPeak.max_w)) instantPeak = h;
  }
  const todayAvgW = todaySamples > 0 ? todayWeighted / todaySamples : null;

  // Custo diario: soma custos diarios gravados + hora em curso, sem usar tarifa atual em dias anteriores.
  const monthPrefix = todayKey.slice(0, 7);
  let anyMissingAll = false;
  let anyMissingMonth = false;
  let allClosedCost = 0;
  let monthClosedCost = 0;
  let monthKwh = liveEnergy;
  const dailyByDate = new Map();
  for (const row of dailyRows) {
    dailyByDate.set(row.date, row);
    const kwh = Number(row.kwh) || 0;
    const cost = numOrNull(row.cost_brl);
    if (kwh > 0.0000001 && cost == null) anyMissingAll = true;
    if (kwh > 0.0000001) allClosedCost += cost ?? 0;
    if (row.date.startsWith(monthPrefix)) {
      if (kwh > 0.0000001 && cost == null) anyMissingMonth = true;
      monthClosedCost += cost ?? 0;
      monthKwh += kwh;
    }
  }
  if (liveHour && liveEnergy > 0.0000001 && liveCost == null) {
    anyMissingAll = true;
    anyMissingMonth = true;
  }
  const allCost = anyMissingAll ? null : round6(allClosedCost + (liveCost ?? 0));
  const monthCost = anyMissingMonth ? null : round6(monthClosedCost + (liveCost ?? 0));
  const todayDaily = dailyByDate.get(todayKey) || null;
  let todayCost = null;
  if (todayDaily && todayDaily.cost_brl == null && (Number(todayDaily.kwh) || 0) > 0.0000001) {
    todayCost = null;
  } else {
    const baseToday = todayDaily && todayDaily.cost_brl != null ? Number(todayDaily.cost_brl) : 0;
    if (liveHour && liveEnergy > 0.0000001 && liveCost == null) todayCost = null;
    else todayCost = round6(baseToday + (liveCost ?? 0));
  }

  const { projection, since: monthSince } = projectMonth({ monthCost, startedAt, now, todayKey });
  const budget = Number.isFinite(Number(cfg.budget_month)) && Number(cfg.budget_month) > 0 ? Number(cfg.budget_month) : null;

  const summary = {
    started_at: startedAt,
    hour_start: liveHour ? liveHour.hour_start : null,
    hour_kwh: liveHour ? round6(liveEnergy) : null,
    hour_cost: liveHour ? liveCost : null,
    hour_avg_w: liveHour ? liveAvgTotal : null,
    hour_peak_w: liveHour ? numOrNull(liveHour.max_w) : null,
    hour_samples: liveHour ? liveSamples : null,
    today_kwh: round6(todayKwh),
    today_cost: todayCost,
    today_avg_w: todayAvgW,
    today_top_hour_w: topHour ? Number(topHour.total_w) : null,
    today_top_hour: topHour ? hourLabel(topHour.hour_start) : null,
    today_peak_w: instantPeak ? instantPeak.max_w : null,
    today_peak_hour: instantPeak ? hourLabel(instantPeak.hour_start) : null,
    today_hours: todaySamples / 3600,
    all_kwh: round6(allKwh),
    all_cost: allCost,
    all_hours: allSamples / 3600,
    all_avg_w: allAvgW,
    missing_hours: missingHours,
    month_cost: monthCost,
    month_budget: budget,
    month_projection: projection,
    month_kwh: round6(monthKwh),
    month_projection_kwh: projectMonth({ monthCost: monthKwh, startedAt, now, todayKey }).projection,
    month_since: monthSince,
    tariff_today_rate: tariffToday ? numOrNull(tariffToday.final_rate_rspkwh) : null,
    tariff_today_origin: tariffToday ? tariffToday.origin : null
  };

  const lanes = buildLanes(live, closedHours, liveHour);
  const processes = buildProcesses(store, live);
  const insights = buildInsights({
    hours: allHours,
    live,
    tariffMap,
    processRows: store.memo('processes' + todayKey, () => store.processesSince(shiftDate(todayKey, -6))),
    diskDays: store.memo('disk', () => store.diskDays()),
    summary,
    startedKey: startedAt ? dateKeyOf(startedAt) : null,
    todayKey,
    now
  });
  const uptimeSeconds = ctx.serverStartedAt ? Math.max(0, (now.getTime() - ctx.serverStartedAt.getTime()) / 1000) : 0;

  const state = {
    generated_at: localIso(now),
    meta: {
      version: '2.0.0',
      started_at: startedAt
    },
    config: {
      base_w: cfg.base_w,
      budget_month: budget == null ? 0 : budget,
      icms_rate: cfg.icms_rate,
      consumer_class: cfg.consumer_class,
      tariff_mode: cfg.tariff_mode
    },
    server: {
      url: ctx.publicUrl || null,
      uptime: formatUptime(uptimeSeconds)
    },
    live: live || null,
    hours: closedHours,
    daily_costs: dailyRows.map(row => ({
      date: row.date,
      kwh: numOrNull(row.kwh),
      tariff_final_rspkwh: numOrNull(row.tariff_final_rspkwh),
      cost_brl: numOrNull(row.cost_brl),
      tariff_origin: row.tariff_origin,
      calculated_at: row.calculated_at
    })),
    tariffs: [...tariffMap.values()].map(tariffToApi),
    tariff_today: tariffToApi(tariffToday),
    summary,
    processes,
    lanes,
    insights
  };
  return state;
}

function formatUptime(seconds) {
  if (seconds < 60) return Math.round(seconds) + ' s';
  if (seconds < 3600) return Math.round(seconds / 60) + ' min';
  const hours = seconds / 3600;
  if (hours < 24) return nf1.format(hours) + ' h';
  const days = Math.floor(hours / 24);
  const rest = Math.floor(hours % 24);
  return days + ' dias ' + rest + ' h';
}

function buildLanes(live, closedHours, liveHour) {
  const empty = { spark: [] };
  if (!live && !closedHours.length) {
    return {
      memory: { ...empty }, network: { ...empty }, gpu: { ...empty }, disk: { ...empty }
    };
  }
  const l = live || {};
  let netDown = 0, netUp = 0, hasNet = false;
  let peakMem = null;
  for (const h of closedHours) {
    if (h.net_down_gb != null) { netDown += Number(h.net_down_gb) || 0; hasNet = true; }
    if (h.net_up_gb != null) { netUp += Number(h.net_up_gb) || 0; hasNet = true; }
    if (h.ram_max_gb != null) {
      const m = Number(h.ram_max_gb);
      if (peakMem == null || m > peakMem) peakMem = m;
    }
  }
  if (liveHour) {
    if (liveHour.net_down_gb != null) { netDown += Number(liveHour.net_down_gb) || 0; hasNet = true; }
    if (liveHour.net_up_gb != null) { netUp += Number(liveHour.net_up_gb) || 0; hasNet = true; }
    if (liveHour.ram_max_gb != null || liveHour.ram_gb != null) {
      const m = Number(liveHour.ram_max_gb != null ? liveHour.ram_max_gb : liveHour.ram_gb);
      if (peakMem == null || m > peakMem) peakMem = m;
    }
  }
  const procs = Array.isArray(l.processes) ? l.processes : [];
  let biggest = null;
  for (const pr of procs) {
    if (!pr || !pr.name || pr.name === 'Outros') continue;
    if (pr.ram_gb != null && (!biggest || Number(pr.ram_gb) > Number(biggest.ram_gb))) biggest = pr;
  }
  return {
    memory: {
      value_gb: numOrNull(l.memory_gb ?? l.avg_ram_gb),
      total_gb: numOrNull(l.memory_total_gb),
      pct: numOrNull(l.memory_pct),
      free_gb: numOrNull(l.memory_free_gb),
      biggest_name: biggest ? biggest.name : null,
      biggest_gb: biggest ? Number(biggest.ram_gb) : null,
      peak_gb: peakMem,
      spark: Array.isArray(l.recent_memory_gb) ? l.recent_memory_gb : []
    },
    network: {
      down_mbps: numOrNull(l.net_down_mbps),
      up_mbps: numOrNull(l.net_up_mbps),
      interfaces: l.interfaces || null,
      down_total_gb: hasNet ? netDown : null,
      up_total_gb: hasNet ? netUp : null,
      spark: Array.isArray(l.recent_net_mbps) ? l.recent_net_mbps : []
    },
    gpu: {
      watts: numOrNull(l.now_gpu_w),
      util_pct: numOrNull(l.gpu_util_pct ?? l.avg_gpu_util_pct),
      vram_gb: numOrNull(l.gpu_vram_gb ?? l.avg_gpu_vram_gb),
      vram_total_gb: numOrNull(l.gpu_vram_total_gb),
      temp_c: numOrNull(l.gpu_temp_c ?? l.avg_gpu_temp_c),
      fan_pct: numOrNull(l.gpu_fan_pct ?? l.avg_gpu_fan_pct),
      spark: Array.isArray(l.recent_gpu_w) ? l.recent_gpu_w : []
    },
    disk: {
      write_mbps: numOrNull(l.disk_write_mbps),
      read_mbps: numOrNull(l.disk_read_mbps),
      free_gb: numOrNull(l.disk_free_gb),
      total_gb: numOrNull(l.disk_total_gb),
      spark: Array.isArray(l.recent_disk_write_mbps) ? l.recent_disk_write_mbps : []
    }
  };
}

function buildProcesses(store, live) {
  if (live && Array.isArray(live.processes) && live.processes.length) {
    return live.processes.map(p => ({
      name: p.name,
      watts: numOrNull(p.watts) ?? 0,
      share: numOrNull(p.share) ?? 0,
      ram_gb: numOrNull(p.ram_gb) ?? 0
    }));
  }
  return store.latestProcesses().map(p => ({
    name: p.name,
    watts: numOrNull(p.watts) ?? 0,
    share: numOrNull(p.share) ?? 0,
    ram_gb: numOrNull(p.ram_gb) ?? 0
  }));
}

export function buildLivePayload(store, live, ctx = {}) {
  const full = buildModel(store, live, ctx);
  return {
    generated_at: full.generated_at,
    live: full.live,
    summary: full.summary,
    lanes: full.lanes,
    processes: full.processes,
    insights: full.insights,
    tariff_today: full.tariff_today
  };
}

function nfCsv(v, digits = 2) {
  if (v === null || v === undefined) return '';
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return n.toFixed(digits).replace('.', ',');
}

export function buildCsv(store, range = 'all', live = null, ctx = {}) {
  const model = buildModel(store, live, ctx);
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  let cutoffMs = null;
  if (range === 'today') cutoffMs = dayStartMs(dateKeyOf(now));
  else if (range === '7d') cutoffMs = now.getTime() - 7 * 86400000;
  else if (range === '30d') cutoffMs = now.getTime() - 30 * 86400000;
  let rows = model.hours.filter(h => {
    if (cutoffMs == null) return true;
    const ms = new Date(h.hour_start).getTime();
    return ms >= cutoffMs;
  });
  const nowParts = localParts(now);
  const liveIsCurrent = !!(model.live && model.live.hour_start
    && dateOfStart(model.live.hour_start) === nowParts.dateKey
    && hourOfStart(model.live.hour_start) === nowParts.hour);
  if (model.live && liveIsCurrent && Number(model.live.samples_this_hour) > 0) {
    const lh = model.live;
    const liveHourStart = lh.hour_start;
    if (liveHourStart && !rows.some(h => h.hour_start === liveHourStart)) {
      const ms = new Date(liveHourStart).getTime();
      if (cutoffMs == null || ms >= cutoffMs) {
        const tariff = store.tariff(dateOfStart(liveHourStart));
        const rate = tariff ? numOrNull(tariff.final_rate_rspkwh) : null;
        const energy = Number(lh.energy_kwh_this_hour) || 0;
        rows.push({
          hour_start: liveHourStart,
          samples: Number(lh.samples_this_hour) || 0,
          partial: true,
          cpu_w: numOrNull(lh.avg_cpu_w),
          gpu_w: numOrNull(lh.avg_gpu_w),
          base_w: numOrNull(lh.avg_base_w),
          total_w: numOrNull(lh.avg_total_w),
          energy_kwh: energy,
          ram_gb: numOrNull(lh.avg_ram_gb),
          net_down_gb: numOrNull(lh.net_down_gb_hour),
          net_up_gb: numOrNull(lh.net_up_gb_hour),
          disk_read_gb: numOrNull(lh.disk_read_gb_hour),
          disk_write_gb: numOrNull(lh.disk_write_gb_hour),
          state: lh.state || null,
          live: true,
          cost_brl: rate != null ? round6(energy * rate) : null,
          tariff_rate: rate
        });
      }
    }
  }
  rows.sort((a, b) => new Date(a.hour_start) - new Date(b.hour_start));
  const lines = [
    'hora_inicio;amostras;parcial;cpu_w;gpu_w;base_w;media_w;energia_kwh;memoria_gb;rede_down_gb;rede_up_gb;disco_leitura_gb;disco_escrita_gb;tarifa_rspkwh;custo_brl;estado;origem'
  ];
  for (const h of rows) {
    const tariff = store.tariff(dateOfStart(h.hour_start));
    const rate = h.tariff_rate !== undefined ? h.tariff_rate : (tariff ? numOrNull(tariff.final_rate_rspkwh) : null);
    const cost = h.cost_brl !== undefined ? h.cost_brl : (rate != null ? round6((Number(h.energy_kwh) || 0) * rate) : null);
    lines.push([
      h.hour_start,
      String(h.samples ?? 0),
      h.partial ? 'sim' : 'nao',
      nfCsv(h.cpu_w, 2),
      nfCsv(h.gpu_w, 2),
      nfCsv(h.base_w, 2),
      nfCsv(h.total_w, 2),
      nfCsv(h.energy_kwh, 5),
      nfCsv(h.ram_gb, 3),
      nfCsv(h.net_down_gb, 5),
      nfCsv(h.net_up_gb, 5),
      nfCsv(h.disk_read_gb, 5),
      nfCsv(h.disk_write_gb, 5),
      nfCsv(rate, 6),
      nfCsv(cost, 6),
      h.live ? 'em_curso' : (h.partial ? 'parcial' : 'fechada'),
      h.live ? 'coletor' : (h.source || 'coletor')
    ].join(';'));
  }
  // BOM UTF-8 e CRLF para Excel em pt-BR.
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}
