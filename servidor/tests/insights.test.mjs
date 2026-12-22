import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, closeDatabase, createStore, upsertTariff, upsertHour, recordDiskDay } from '../db.mjs';
import { projectMonth } from '../insights.mjs';
import { buildModel } from '../model.mjs';

const RATE = 1;

function setup(hours) {
  const db = openDatabase(':memory:');
  for (const date of new Set(hours.map(h => h.hour_start.slice(0, 10)))) {
    upsertTariff(db, { date, final_rate_rspkwh: RATE, valid_from: '2026-08-22', valid_to: '2027-08-21' });
  }
  for (const h of hours) upsertHour(db, h);
  return db;
}

function hour(start, extra = {}) {
  return {
    hour_start: `${start}:00:00-03:00`, samples: 3600, cpu_w: 50, gpu_w: 21, base_w: 29, total_w: 100,
    energy_kwh: 0.1, max_w: 150, active_seconds: 3600, active_kwh: 0.1, state: 'active', ...extra
  };
}

const idle = { state: 'idle', active_seconds: 0, active_kwh: 0, idle_seconds: 3600, idle_kwh: 0.1 };

function model(hours, now, live = null, prepare = () => {}) {
  const db = setup(hours);
  try {
    prepare(db);
    return buildModel(createStore(db), live, { now: new Date(now) });
  } finally {
    closeDatabase(db);
  }
}

test('projecao usa o ritmo desde a primeira medicao, nao desde o dia 1', () => {
  const r = projectMonth({
    monthCost: 20, startedAt: '2026-12-11T00:00:00-03:00', todayKey: '2026-12-21', now: new Date('2026-12-21T00:00:00-03:00')
  });
  assert.equal(r.projection, 42);
  assert.equal(r.since, '2026-12-11T00:00:00-03:00');
});

test('projecao de mes medido por inteiro e virada de ano', () => {
  const r = projectMonth({
    monthCost: 10, startedAt: '2026-11-01T00:00:00-03:00', todayKey: '2026-12-11', now: new Date('2026-12-11T00:00:00-03:00')
  });
  assert.equal(r.projection, 31);
  assert.equal(r.since, null);
});

test('sem 6 horas de medicao ou sem tarifa nao ha projecao', () => {
  const base = { startedAt: '2026-12-11T00:00:00-03:00', todayKey: '2026-12-11', now: new Date('2026-12-11T05:00:00-03:00') };
  assert.equal(projectMonth({ ...base, monthCost: 1 }).projection, null);
  assert.equal(projectMonth({ ...base, monthCost: null }).projection, null);
});

test('pico instantaneo e maior media horaria sao valores separados', () => {
  const { summary } = model([hour('2026-12-16T08', { max_w: 300 }), hour('2026-12-16T09', { total_w: 120 })], '2026-12-16T10:00:00-03:00');
  assert.deepEqual([summary.today_peak_w, summary.today_peak_hour], [300, '08:00']);
  assert.deepEqual([summary.today_top_hour_w, summary.today_top_hour], [120, '09:00']);
});

test('comparacao para no mesmo horario e ignora o dia incompleto do inicio', () => {
  const { insights } = model([
    hour('2026-12-14T20', { energy_kwh: 9 }),
    hour('2026-12-15T00'), hour('2026-12-15T01'), hour('2026-12-15T12', { energy_kwh: 5 }),
    hour('2026-12-16T00')
  ], '2026-12-16T01:30:00-03:00');
  assert.deepEqual(insights.compare, { yesterday_kwh: 0.15, average_kwh: 0.15, average_days: 1 });
});

test('gasto por programa rateia so CPU e GPU e soma o medido', () => {
  const { insights } = model([
    hour('2026-12-16T08', { processes: [{ name: 'Outros', watts: 60 }, { name: 'steamwebhelper', watts: 40 }] })
  ], '2026-12-16T09:00:00-03:00');
  const [steam, rest] = insights.consumers.today;
  assert.equal(steam.label, 'Steam');
  assert.equal(steam.kwh, 0.0284);
  assert.equal(steam.avg_w, 28.4);
  assert.equal(rest.name, 'Outros');
  assert.equal(Math.round((steam.kwh + rest.kwh) * 1000), 71);
});

test('alerta de ocioso aponta o programa e nao conta hora com download grande', () => {
  const processes = [{ name: 'steamwebhelper', watts: 50 }];
  const { insights } = model([
    hour('2026-12-16T01', { ...idle, processes }), hour('2026-12-16T02', { ...idle, processes }),
    hour('2026-12-16T03', { ...idle, processes, net_down_gb: 80 })
  ], '2026-12-16T04:00:00-03:00');
  const alert = insights.alerts.find(a => a.kind === 'ocioso');
  assert.match(alert.title, /^R\$\s0,20 gastos hoje/);
  assert.match(alert.detail, /67% do consumo do dia\. .*Steam, cerca de 71 W/);
});

test('alerta de disco usa a queda registrada e some com espaco folgado', () => {
  const live = free => ({ disk_free_gb: free, disk_total_gb: 1000 });
  const run = free => model([], '2026-12-16T04:00:00-03:00', live(free), db => recordDiskDay(db, '2026-12-12', 400, 1000)).insights.alerts;
  assert.match(run(73).find(a => a.kind === 'disco').detail, /Restam 7%.*Eram 400 GB em 12\/12/);
  assert.equal(run(300).some(a => a.kind === 'disco'), false);
});

test('banco vazio e sem leitura nao quebra as leituras derivadas', () => {
  const { insights, summary } = model([], '2026-12-16T04:00:00-03:00');
  assert.deepEqual(insights.alerts, []);
  assert.deepEqual(insights.consumers, { today: [], week: [] });
  assert.equal(insights.compare.average_kwh, null);
  assert.equal(summary.month_projection, null);
});
