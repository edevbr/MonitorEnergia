import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, closeDatabase, createStore, upsertHour, upsertTariff } from '../db.mjs';
import { createLocalStore } from '../local.mjs';
import { buildModel, buildCsv } from '../model.mjs';
import { setTimeZone, localIso, dayStartMs } from '../time.mjs';

const hour = (start, extra = {}) => ({
  v: 2, hour_start: `${start}:00:00-03:00`, samples: 3600, partial: false, cpu_w: 50, gpu_w: 20, base_w: 30, total_w: 100,
  energy_kwh: 0.1, min_w: 90, max_w: 140, ram_gb: 20, ram_max_gb: 22, net_down_gb: 1, net_up_gb: 0.1,
  active_seconds: 3600, idle_seconds: 0, unknown_seconds: 0, active_kwh: 0.1, idle_kwh: 0, unknown_kwh: 0, state: 'active',
  processes: [{ name: 'chrome', watts: 30, share: 43, ram_gb: 2 }, { name: 'Outros', watts: 40, share: 57, ram_gb: 9 }],
  saved_at: `${start}:59:59-03:00`, ...extra
});
const hours = [hour('2026-12-14T10'), hour('2026-12-15T09', { state: 'idle', idle_kwh: 0.1, active_kwh: 0, max_w: 300 }), hour('2026-12-16T08')];
const live = {
  updated_at: '2026-12-16T09:30:00-03:00', hour_start: '2026-12-16T09:00:00-03:00', samples_this_hour: 1800, now_total_w: 120,
  avg_cpu_w: 50, avg_gpu_w: 20, avg_base_w: 30, avg_total_w: 100, energy_kwh_this_hour: 0.05, max_w: 150, state: 'active',
  disk_free_gb: 50, disk_total_gb: 1000, memory_total_gb: 64, processes: [{ name: 'chrome', watts: 70, share: 100, ram_gb: 2 }]
};
const now = new Date('2026-12-16T09:30:00-03:00');
const raw = { config: { tariff_mode: 'fixa', tariff_rspkwh: 0.9, budget_month: 60, base_w: 30 }, started_at: '2026-12-14T10:00:00-03:00', hours };

test('painel local e servidor chegam aos mesmos numeros com as mesmas horas', () => {
  const db = openDatabase(':memory:');
  try {
    for (const date of ['2026-12-14', '2026-12-15', '2026-12-16']) upsertTariff(db, { date, final_rate_rspkwh: 0.9, origin: 'fixa' });
    for (const h of hours) upsertHour(db, h);
    const server = buildModel(createStore(db), live, { now });
    const local = buildModel(createLocalStore(raw), live, { now });
    assert.deepEqual(local.summary, server.summary);
    assert.deepEqual(local.insights, server.insights);
    assert.equal(buildCsv(createLocalStore(raw), 'all', live, { now }), buildCsv(createStore(db), 'all', live, { now }));
  } finally {
    closeDatabase(db);
  }
});

test('hora repetida no arquivo local vale pela ultima linha, e linha quebrada nao derruba o painel', () => {
  const store = createLocalStore({ ...raw, hours: [hours[2], { lixo: true }, hour('2026-12-16T08', { energy_kwh: 0.2 })] });
  assert.equal(store.hours().length, 1);
  assert.equal(store.hours()[0].energy_kwh, 0.2);
});

test('sem tarifa informada o custo fica vazio, nunca zero', () => {
  const store = createLocalStore({ ...raw, config: { tariff_mode: 'fixa', tariff_rspkwh: 0 } });
  const { summary } = buildModel(store, live, { now });
  assert.equal(summary.today_cost, null);
  assert.equal(summary.today_kwh, 0.15);
});

test('queda de disco sai das horas gravadas', () => {
  const store = createLocalStore({ ...raw, hours: [hour('2026-12-15T09', { disk_free_gb: 300, disk_total_gb: 1000 }), hours[2]] });
  const { insights } = buildModel(store, live, { now });
  assert.match(insights.alerts.find(a => a.kind === 'disco').detail, /Eram 300 GB em 15\/12/);
});

test('datas seguem o fuso configurado, inclusive com horario de verao', () => {
  try {
    setTimeZone('America/Manaus');
    assert.equal(localIso(new Date('2026-12-16T12:00:00Z')), '2026-12-16T08:00:00-04:00');
    setTimeZone('Europe/Lisbon');
    assert.equal(dayStartMs('2026-07-01'), Date.parse('2026-06-30T23:00:00Z'));
    assert.equal(dayStartMs('2026-10-26') - dayStartMs('2026-10-25'), 25 * 3600000);
    setTimeZone('Asia/Kolkata');
    assert.equal(localIso(new Date('2026-12-16T00:00:00Z')), '2026-12-16T05:30:00+05:30');
  } finally {
    setTimeZone('America/Sao_Paulo');
  }
});
