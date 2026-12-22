import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMonitorServer } from '../server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');

function tariffFor(date) {
  return {
    date,
    base_rate_rspkwh: 0.75975,
    pis_pct: 0.44,
    cofins_pct: 2.03,
    icms_pct: 17,
    flag_level: 'verde',
    flag_value_rsp100kwh: 0,
    flag_value_rspkwh: 0,
    flag_competence: `${date.slice(0, 7)}-01`,
    final_rate_rspkwh: 0.938543,
    resolution: '3602',
    valid_from: '2026-08-22',
    valid_to: '2027-08-21',
    tax_reference: '12/2026',
    source_url: 'https://www.celesc.com.br/tarifas-de-energia',
    flag_url: 'https://dadosabertos.aneel.gov.br/bandeira.csv'
  };
}

const livePayload = {
  updated_at: '2026-12-16T15:10:00-03:00',
  hour_start: '2026-12-16T15:00:00-03:00',
  samples_this_hour: 1800,
  now_cpu_w: 100,
  now_gpu_w: 21,
  now_base_w: 29,
  now_total_w: 150,
  avg_cpu_w: 100,
  avg_gpu_w: 11,
  avg_base_w: 29,
  avg_total_w: 140,
  energy_kwh_this_hour: 0.07,
  max_w: 160,
  avg_ram_gb: 30,
  max_ram_gb: 31,
  net_down_gb_hour: 0.1,
  net_up_gb_hour: 0.01,
  state: 'active',
  active_seconds: 1800,
  idle_seconds: 0,
  unknown_seconds: 0,
  active_kwh: 0.07,
  idle_kwh: 0,
  unknown_kwh: 0,
  memory_gb: 30,
  memory_total_gb: 64,
  memory_pct: 46.9,
  memory_free_gb: 34,
  net_down_mbps: 1.2,
  net_up_mbps: 0.1,
  interfaces: 'Ethernet 1 Gb',
  disk_read_mbps: 0.5,
  disk_write_mbps: 2,
  disk_free_gb: 300,
  disk_total_gb: 1000,
  gpu_util_pct: 25,
  gpu_vram_gb: 4,
  gpu_vram_total_gb: 16,
  gpu_temp_c: 50,
  gpu_fan_pct: 30,
  processes: [{ name: 'Chrome', watts: 40, share: 30, ram_gb: 3 }],
  recent_total_w: [140, 150],
  recent_memory_gb: [29.5, 30],
  recent_net_mbps: [1, 1.3],
  recent_gpu_w: [10, 11],
  recent_disk_write_mbps: [1, 2],
  recent_disk_read_mbps: [0.4, 0.5]
};

const hourRecord = {
  hour_start: '2026-12-16T14:00:00-03:00',
  samples: 3600,
  partial: false,
  cpu_w: 80,
  gpu_w: 20,
  base_w: 29,
  total_w: 129,
  energy_kwh: 0.129,
  min_w: 100,
  max_w: 170,
  ram_gb: 29,
  ram_max_gb: 31,
  net_down_gb: 1.2,
  net_up_gb: 0.1,
  active_seconds: 3600,
  idle_seconds: 0,
  unknown_seconds: 0,
  active_kwh: 0.129,
  idle_kwh: 0,
  unknown_kwh: 0,
  state: 'active',
  saved_at: '2026-12-16T15:00:00-03:00',
  processes: [{ name: 'Chrome', watts: 40, share: 30, ram_gb: 3 }]
};

async function withServer(fn, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monitorenergia-srv-'));
  const app = createMonitorServer({
    dbPath: path.join(dir, 'monitor.db'),
    publicDir,
    ingestToken: 'segredo',
    publicUrl: 'http://energia.local',
    now: () => new Date('2026-12-16T15:10:00-03:00'),
    fetchTariff: async (dateKey) => tariffFor(dateKey),
    ...opts
  });
  const addr = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    await app.ensureTariffToday();
    return await fn(app, base);
  } finally {
    await app.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { }
  }
}

test('ingestao exige token, recebe ao vivo e horas, e serve state/health/CSV/pagina', async () => {
  await withServer(async (app, base) => {
    let res = await fetch(base + '/api/ingest', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'live', live: livePayload })
    });
    assert.equal(res.status, 401);

    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer segredo' };
    res = await fetch(base + '/api/ingest', {
      method: 'POST', headers,
      body: JSON.stringify({ kind: 'live', live: livePayload })
    });
    assert.equal(res.status, 200);

    res = await fetch(base + '/api/state');
    let state = await res.json();
    assert.equal(state.summary.today_kwh, 0.07);
    assert.equal(state.tariff_today.final_rate_rspkwh, 0.938543);
    assert.equal(state.tariff_today.origin, 'celesc');
    assert.equal(state.lanes.memory.value_gb, 30);
    assert.equal(state.processes[0].name, 'Chrome');
    assert.equal(state.summary.today_cost, Math.round(0.07 * 0.938543 * 1e6) / 1e6);
    assert.equal(state.summary.hour_kwh, 0.07);
    assert.equal(state.summary.hour_cost, Math.round(0.07 * 0.938543 * 1e6) / 1e6);
    assert.equal(state.summary.hour_avg_w, 140);
    assert.equal(state.summary.hour_peak_w, 160);
    assert.equal(state.hour_series.hour_start, livePayload.hour_start);
    assert.deepEqual(state.hour_series.points, [[600, 150]]);

    res = await fetch(base + '/api/ingest', {
      method: 'POST', headers,
      body: JSON.stringify({ kind: 'hours', records: [hourRecord] })
    });
    assert.equal(res.status, 200);
    const ingest = await res.json();
    assert.equal(ingest.imported, 1);

    res = await fetch(base + '/api/state');
    state = await res.json();
    assert.equal(state.hours.length, 1);
    assert.equal(state.hours[0].hour_start, hourRecord.hour_start);
    assert.equal(state.hours[0].cost_brl, Math.round(0.129 * 0.938543 * 1e6) / 1e6);
    assert.equal(state.summary.today_kwh, Math.round(0.199 * 1e6) / 1e6);
    const expectedToday = Math.round(
      (state.hours[0].cost_brl + Math.round(0.07 * 0.938543 * 1e6) / 1e6) * 1e6
    ) / 1e6;
    assert.equal(state.summary.today_cost, expectedToday);

    res = await fetch(base + '/api/live');
    const live = await res.json();
    assert.equal(live.live.now_total_w, 150);
    assert.equal(live.summary.all_kwh, 0.199);
    assert.equal(live.summary.hour_kwh, 0.07);
    assert.equal(live.hour_series.hour_start, livePayload.hour_start);
    assert.deepEqual(live.hour_series.points, [[600, 150]]);

    res = await fetch(base + '/health');
    const health = await res.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.hours, 1);
    assert.equal(health.tariff_today_rate, 0.938543);
    assert.equal(health.tariff_today_origin, 'celesc');

    res = await fetch(base + '/api/export.csv?range=all');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /attachment/);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const csv = buf.toString('utf8');
    assert.match(csv, /hora_inicio;amostras;parcial;.*;tarifa_rspkwh;custo_brl;estado;origem/);
    assert.match(csv, /2026-12-16T14:00:00-03:00;3600;nao;80,00;20,00;29,00;129,00;0,12900;/);
    assert.match(csv, /;0,938543;/);
    assert.match(csv, /em_curso;coletor/);

    res = await fetch(base + '/energia');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('__INITIAL_DATA__') === false);
    assert.ok(html.includes('/turno.js'));
    assert.ok(html.includes('"today_kwh":0.199'));
    res = await fetch(base + '/turno.js');
    assert.equal(res.status, 200);
    const js = await res.text();
    assert.doesNotThrow(() => new Function(js));
  });
});

test('anel da hora atual guarda um ponto por segundo, substitui repetido e reinicia na virada', async () => {
  await withServer(async (app) => {
    app.setLive({ ...livePayload });
    assert.ok(livePayload.hour_start === app.getHourSeries().hour_start);
    assert.deepEqual(app.getHourSeries().points, [[600, 150]]);

    app.setLive({ ...livePayload, now_total_w: 180 });
    assert.deepEqual(app.getHourSeries().points, [[600, 180]]);

    app.setLive({
      ...livePayload,
      updated_at: '2026-12-16T15:10:01-03:00',
      now_total_w: 160
    });
    assert.deepEqual(app.getHourSeries().points, [[600, 180], [601, 160]]);

    app.setLive({
      ...livePayload,
      hour_start: '2026-12-16T16:00:00-03:00',
      updated_at: '2026-12-16T16:00:02-03:00',
      now_total_w: 120
    });
    assert.equal(app.getHourSeries().hour_start, '2026-12-16T16:00:00-03:00');
    assert.deepEqual(app.getHourSeries().points, [[2, 120]]);
  });
});

test('SSE entrega evento ao vivo e encerra ao abortar', async () => {
  await withServer(async (app, base) => {
    await fetch(base + '/api/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer segredo' },
      body: JSON.stringify({ kind: 'live', live: livePayload })
    });
    const controller = new AbortController();
    const res = await fetch(base + '/api/live', {
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('data: ')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    controller.abort();
    assert.ok(text.includes('retry: 2000'));
    assert.ok(text.includes('"now_total_w":150'));
    assert.ok(text.includes('"hour_series"'));
    assert.ok(text.includes('"points":[[600,150]]'));
  });
});

test('tarifa em cache quando a Celesc falha e vigencia ainda cobre o dia', async () => {
  let failDate = null;
  const fetchStub = async (dateKey) => {
    if (dateKey === failDate) throw new Error('Celesc indisponivel');
    return tariffFor(dateKey);
  };
  await withServer(async (app, base) => {
    failDate = '2026-12-17';
    const t = await app.ensureTariff('2026-12-17');
    assert.equal(t.origin, 'cache');
    assert.equal(t.final_rate_rspkwh, 0.938543);
    const model = app.getModel();
    const cached = model.tariffs.find(x => x.date === '2026-12-17');
    assert.ok(cached);
    assert.equal(cached.origin, 'cache');
    const health = await (await fetch(base + '/health')).json();
    assert.match(health.tariff_error, /Celesc indisponivel/);
  }, { fetchTariff: fetchStub });
});
