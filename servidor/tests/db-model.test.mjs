import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openDatabase, closeDatabase, createStore, upsertTariff, upsertHour, recomputeDailyCost,
  listDailyCosts, getTariff, getMeta
} from '../db.mjs';
import { buildModel, buildCsv } from '../model.mjs';

function tariff(date, finalRate) {
  return {
    date,
    base_rate_rspkwh: 0.75,
    pis_pct: 0.44,
    cofins_pct: 2.03,
    icms_pct: 17,
    flag_level: 'verde',
    flag_value_rsp100kwh: 0,
    flag_value_rspkwh: 0,
    flag_competence: `${date.slice(0, 7)}-01`,
    final_rate_rspkwh: finalRate,
    resolution: '3602',
    valid_from: '2026-08-22',
    valid_to: '2027-08-21',
    tax_reference: '12/2026',
    source_url: 'https://www.celesc.com.br/tarifas-de-energia',
    flag_url: 'https://dadosabertos.aneel.gov.br/bandeira.csv',
    fetched_at: `${date}T00:05:00-03:00`,
    origin: 'celesc'
  };
}

function hour(hourStart, energy, extra = {}) {
  return {
    hour_start: hourStart,
    samples: 3600,
    partial: false,
    cpu_w: 70,
    gpu_w: 20,
    base_w: 29,
    total_w: 119,
    energy_kwh: energy,
    min_w: 100,
    max_w: 150,
    ram_gb: 28.5,
    ram_max_gb: 30,
    net_down_gb: 0.5,
    net_up_gb: 0.05,
    active_seconds: 3600,
    idle_seconds: 0,
    unknown_seconds: 0,
    active_kwh: energy,
    idle_kwh: 0,
    unknown_kwh: 0,
    state: 'active',
    saved_at: hourStart,
    ...extra
  };
}

function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monitorenergia-db-'));
  const db = openDatabase(path.join(dir, 'monitor.db'));
  try {
    return fn(db, dir);
  } finally {
    closeDatabase(db);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { }
  }
}

test('custo diario fica gravado com a tarifa de cada dia quando a tarifa muda no meio do mes', () => {
  withDb(db => {
    upsertTariff(db, tariff('2026-12-01', 0.9));
    upsertHour(db, hour('2026-12-01T10:00:00-03:00', 1.0));
    upsertTariff(db, tariff('2026-12-02', 1.0));
    upsertHour(db, hour('2026-12-02T10:00:00-03:00', 2.0));
    const daily = listDailyCosts(db);
    assert.equal(daily.find(d => d.date === '2026-12-01').cost_brl, 0.9);
    assert.equal(daily.find(d => d.date === '2026-12-02').cost_brl, 2.0);

    const model = buildModel(createStore(db), null, { now: new Date('2026-12-02T15:00:00-03:00') });
    assert.equal(model.summary.all_kwh, 3.0);
    assert.equal(model.summary.all_cost, 2.9);
    assert.equal(model.summary.month_cost, 2.9);
    assert.equal(model.summary.today_cost, 2.0);
    assert.equal(model.hours.length, 2);
    assert.equal(model.hours[0].cost_brl, 0.9);
    assert.equal(model.hours[1].cost_brl, 2.0);
  });
});

test('dia sem tarifa mostra custo nulo e nao inventa valor; tarifa depois recalcula', () => {
  withDb(db => {
    upsertTariff(db, tariff('2026-12-01', 0.9));
    upsertHour(db, hour('2026-12-01T10:00:00-03:00', 1.0));
    upsertHour(db, hour('2026-12-03T10:00:00-03:00', 1.0));
    let daily = listDailyCosts(db);
    assert.equal(daily.find(d => d.date === '2026-12-03').cost_brl, null);
    let model = buildModel(createStore(db), null, { now: new Date('2026-12-03T15:00:00-03:00') });
    assert.equal(model.summary.today_cost, null);
    assert.equal(model.summary.all_cost, null);

    upsertTariff(db, tariff('2026-12-03', 1.1));
    daily = listDailyCosts(db);
    assert.equal(daily.find(d => d.date === '2026-12-03').cost_brl, 1.1);
    model = buildModel(createStore(db), null, { now: new Date('2026-12-03T15:00:00-03:00') });
    assert.equal(model.summary.today_cost, 1.1);
    assert.equal(model.summary.all_cost, 2.0);
  });
});

test('hora em curso entra nos totais e no payload ao vivo sem gravar por segundo', () => {
  withDb(db => {
    upsertTariff(db, tariff('2026-12-16', 0.938543));
    upsertHour(db, hour('2026-12-16T13:00:00-03:00', 0.12));
    const live = {
      updated_at: '2026-12-16T14:30:00-03:00',
      hour_start: '2026-12-16T14:00:00-03:00',
      samples_this_hour: 1800,
      now_cpu_w: 90,
      now_gpu_w: 25,
      now_base_w: 29,
      now_total_w: 144,
      avg_cpu_w: 80,
      avg_gpu_w: 20,
      avg_base_w: 29,
      avg_total_w: 129,
      energy_kwh_this_hour: 0.0645,
      max_w: 160,
      avg_ram_gb: 29.5,
      max_ram_gb: 31,
      net_down_gb_hour: 0.2,
      net_up_gb_hour: 0.02,
      state: 'active',
      active_seconds: 1800,
      idle_seconds: 0,
      unknown_seconds: 0,
      active_kwh: 0.0645,
      idle_kwh: 0,
      unknown_kwh: 0,
      memory_gb: 29.5,
      memory_total_gb: 64,
      memory_pct: 46.1,
      memory_free_gb: 34.5,
      net_down_mbps: 0.4,
      net_up_mbps: 0.05,
      interfaces: 'Ethernet 1 Gb',
      disk_read_mbps: 0.1,
      disk_write_mbps: 1.3,
      disk_free_gb: 312,
      disk_total_gb: 1000,
      gpu_util_pct: 14,
      gpu_vram_gb: 1.8,
      gpu_vram_total_gb: 16,
      gpu_temp_c: 54,
      gpu_fan_pct: 31,
      processes: [{ name: 'Chrome', watts: 31.2, share: 36, ram_gb: 3.1 }],
      recent_total_w: [120, 125, 129, 144],
      recent_memory_gb: [29, 29.5],
      recent_net_mbps: [0.2, 0.45],
      recent_gpu_w: [19, 20],
      recent_disk_write_mbps: [1.2, 1.3],
      recent_disk_read_mbps: [0.1, 0.1]
    };
    const model = buildModel(createStore(db), live, { now: new Date('2026-12-16T14:30:00-03:00') });
    assert.equal(model.hours.length, 1);
    assert.equal(model.summary.today_kwh, 0.1845);
    assert.equal(model.summary.all_kwh, 0.1845);
    assert.equal(model.summary.today_cost, 0.173161);
    assert.equal(model.summary.hour_start, '2026-12-16T14:00:00-03:00');
    assert.equal(model.summary.hour_kwh, 0.0645);
    assert.equal(model.summary.hour_cost, 0.060536);
    assert.equal(model.summary.hour_avg_w, 129);
    assert.equal(model.summary.hour_peak_w, 160);
    assert.equal(model.summary.hour_samples, 1800);
    assert.equal(model.lanes.memory.value_gb, 29.5);
    assert.equal(model.lanes.gpu.util_pct, 14);
    assert.equal(model.processes[0].name, 'Chrome');
    assert.equal(model.lanes.memory.peak_gb, 31);
  });
});

test('CSV sai com BOM, ponto e virgula e custo pela tarifa diaria', () => {
  withDb(db => {
    upsertTariff(db, tariff('2026-12-01', 0.9));
    upsertHour(db, hour('2026-12-01T10:00:00-03:00', 1.0));
    upsertTariff(db, tariff('2026-12-02', 1.0));
    upsertHour(db, hour('2026-12-02T10:00:00-03:00', 2.0));
    const csv = buildCsv(createStore(db), 'all', null, { now: new Date('2026-12-02T15:00:00-03:00') });
    assert.equal(csv.charCodeAt(0), 0xfeff);
    assert.match(csv, /hora_inicio;amostras;parcial;cpu_w;gpu_w;base_w;media_w;energia_kwh;.*;tarifa_rspkwh;custo_brl;estado;origem/);
    assert.match(csv, /2026-12-01T10:00:00-03:00;3600;nao;70,00;20,00;29,00;119,00;1,00000;/);
    assert.match(csv, /;0,900000;0,900000;fechada;coletor/);
    assert.match(csv, /2026-12-02T10:00:00-03:00;3600;nao;70,00;20,00;29,00;119,00;2,00000;/);
    assert.match(csv, /;1,000000;2,000000;fechada;coletor/);
  });
});

test('armazena metadados e tarifa diaria', () => {
  withDb(db => {
    upsertTariff(db, tariff('2026-12-16', 0.938543));
    const t = getTariff(db, '2026-12-16');
    assert.equal(t.final_rate_rspkwh, 0.938543);
    assert.equal(t.origin, 'celesc');
    assert.equal(getMeta(db, 'schema_version'), '2');
  });
});
