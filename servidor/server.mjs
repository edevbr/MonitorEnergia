import http from 'node:http';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  openDatabase, closeDatabase, createStore, getConfig, setConfigValue, getMeta, setMeta,
  addEvent, upsertHour, getTariff, getLatestTariff, upsertTariff, recomputeDailyCost,
  getHourCount, recordDiskDay
} from './db.mjs';
import { setTimeZone, dateKeyOf, localIso } from './time.mjs';
import { fetchOfficialTariff, isValidForDate } from './celesc.mjs';
import { buildModel, buildLivePayload, buildCsv } from './model.mjs';

const VERSION = '3.0.0';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function sendText(res, status, text, contentType) {
  res.writeHead(status, {
    'Content-Type': contentType || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text)
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', chunk => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('corpo muito grande'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function authorized(req, token) {
  if (!token) return true;
  const h = req.headers['authorization'] || '';
  const bearer = h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : '';
  const alt = String(req.headers['x-monitor-token'] || '').trim();
  return bearer === token || alt === token;
}

export function createMonitorServer(options = {}) {
  const dbPath = options.dbPath || path.resolve('./data/monitor.db');
  const publicDir = options.publicDir || path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
  const publicUrl = options.publicUrl || null;
  const ingestToken = options.ingestToken || '';
  const fixedRate = Number(options.tariffRate) || 0;
  const fetchTariff = options.fetchTariff || (options.tariffMode === 'celesc' ? fetchOfficialTariff : null);
  const nowFn = options.now || (() => new Date());
  const tariffRetryMs = Number(options.tariffRetryMs || 15 * 60 * 1000);
  const db = openDatabase(dbPath);
  const store = createStore(db);
  if (options.configOverrides) {
    for (const [k, v] of Object.entries(options.configOverrides)) {
      if (v !== undefined && v !== null && v !== '') setConfigValue(db, k, v);
    }
  }
  const serverStartedAt = nowFn();
  addEvent(db, 'server_start', `versao ${VERSION}`);
  let live = null;
  let liveReceivedAt = 0;
  let hourSeries = { hour_start: null, points: [] };
  const sseClients = new Set();
  let lastSseLiveStamp = 0;
  let lastSseWriteAt = 0;
  const lastTariffAttempt = new Map();
  let lastTariffError = null;
  let lastTariffErrorAt = 0;
  let lastTariffCheckDate = null;
  let sseTimer = null;
  let tariffTimer = null;
  let closed = false;
  let pageTemplate = null;
  let diskDayRecorded = null;

  function ctx() {
    return {
      now: nowFn(),
      publicUrl,
      serverStartedAt
    };
  }

  function recordHourPoint(liveObj) {
    if (!liveObj || typeof liveObj !== 'object') return null;
    const hs = liveObj.hour_start;
    const w = Number(liveObj.now_total_w);
    const updatedMs = Date.parse(liveObj.updated_at);
    const startMs = Date.parse(hs);
    if (!hs || !Number.isFinite(w) || !Number.isFinite(updatedMs) || !Number.isFinite(startMs)) return null;
    const s = Math.floor((updatedMs - startMs) / 1000);
    if (s < 0 || s >= 3600) return null;
    if (!hourSeries || hourSeries.hour_start !== hs) hourSeries = { hour_start: hs, points: [] };
    const rounded = Math.round(w * 10) / 10;
    const pts = hourSeries.points;
    const last = pts[pts.length - 1];
    if (last && last[0] === s) last[1] = rounded;
    else if (!last || s > last[0]) {
      pts.push([s, rounded]);
      if (pts.length > 3600) pts.splice(0, pts.length - 3600);
    } else {
      const existing = pts.findIndex(p => p[0] === s);
      if (existing >= 0) pts[existing][1] = rounded;
    }
    return { hour_start: hs, s, w: rounded };
  }

  function seriesPayload() {
    const hs = live && live.hour_start ? live.hour_start : null;
    if (!live || !hourSeries || hourSeries.hour_start !== hs) {
      return { hour_start: hs, points: [] };
    }
    return { hour_start: hourSeries.hour_start, points: hourSeries.points.slice() };
  }

  function latestHourPoint() {
    if (!live || !hourSeries || hourSeries.hour_start !== live.hour_start || !hourSeries.points.length) return null;
    const p = hourSeries.points[hourSeries.points.length - 1];
    return { hour_start: hourSeries.hour_start, s: p[0], w: p[1] };
  }

  function livePayloadFull() {
    const payload = buildLivePayload(store, live, ctx());
    payload.hour_series = seriesPayload();
    return payload;
  }

  async function ensureTariff(dateKey, opts = {}) {
    const existing = getTariff(db, dateKey);
    if (fixedRate > 0) {
      if (existing && existing.origin === 'fixa' && existing.final_rate_rspkwh === fixedRate) return existing;
      return upsertTariff(db, { date: dateKey, final_rate_rspkwh: fixedRate, origin: 'fixa', fetched_at: localIso(nowFn()) });
    }
    if (!fetchTariff) return existing;
    if (existing && existing.origin === 'celesc' && !opts.force) return existing;
    const nowMs = Date.now();
    const last = lastTariffAttempt.get(dateKey) || 0;
    if (!opts.force && nowMs - last < tariffRetryMs) return existing;
    lastTariffAttempt.set(dateKey, nowMs);
    try {
      const cfg = getConfig(db);
      const fetched = await fetchTariff(dateKey, cfg);
      if (!isValidForDate(fetched, dateKey)) {
        throw new Error(`vigencia ${fetched.valid_from} a ${fetched.valid_to} nao cobre ${dateKey}`);
      }
      const saved = upsertTariff(db, { ...fetched, date: dateKey, fetched_at: localIso(nowFn()), origin: 'celesc' });
      lastTariffError = null;
      addEvent(db, 'tariff_refresh', `${dateKey}: R$ ${saved.final_rate_rspkwh}/kWh (resolucao ${saved.resolution}, bandeira ${saved.flag_level})`);
      return saved;
    } catch (err) {
      lastTariffError = err.message;
      lastTariffErrorAt = Date.now();
      addEvent(db, 'tariff_error', `${dateKey}: ${err.message}`);
      const latest = getLatestTariff(db, dateKey);
      if (latest && isValidForDate(latest, dateKey) && latest.final_rate_rspkwh != null) {
        const saved = upsertTariff(db, {
          ...latest,
          date: dateKey,
          fetched_at: localIso(nowFn()),
          origin: 'cache'
        });
        addEvent(db, 'tariff_cache', `${dateKey}: usando tarifa em cache de ${latest.date}`);
        return saved;
      }
      // Sem tarifa valida para o dia: mantem o custo diario sem valor em reais.
      recomputeDailyCost(db, dateKey);
      return existing || null;
    }
  }

  async function ensureTariffsForDates(dates) {
    for (const dateKey of dates) {
      if (!dateKey) continue;
      try {
        await ensureTariff(dateKey);
      } catch (err) {
        lastTariffError = err.message;
        lastTariffErrorAt = Date.now();
      }
    }
  }

  async function tariffTick() {
    if (closed) return;
    const today = dateKeyOf(nowFn());
    const existing = getTariff(db, today);
    const need = today !== lastTariffCheckDate || !existing || existing.origin !== 'celesc' || (lastTariffError && Date.now() - lastTariffErrorAt > tariffRetryMs);
    if (need) {
      lastTariffCheckDate = today;
      try {
        await ensureTariff(today);
        // Corrige custos diarios de hoje e de dias anteriores que ainda estejam sem tarifa.
        recomputeDailyCost(db, today);
      } catch { /* erro registrado em ensureTariff */ }
    }
  }

  function getPageHtml() {
    if (!pageTemplate) {
      const pagePath = path.join(publicDir, 'turno.html');
      pageTemplate = fs.readFileSync(pagePath, 'utf8');
    }
    const data = buildModel(store, live, ctx());
    data.hour_series = seriesPayload();
    const safeJson = JSON.stringify(data).replace(/</g, '\\u003c');
    return pageTemplate.replace('__INITIAL_DATA__', () => safeJson);
  }

  function getStaticJs() {
    try {
      return fs.readFileSync(path.join(publicDir, 'turno.js'), 'utf8');
    } catch {
      return null;
    }
  }

  function broadcastLive(force) {
    if (closed || sseClients.size === 0) return;
    if (!force && liveReceivedAt && liveReceivedAt === lastSseLiveStamp) return;
    let payload;
    try {
      payload = buildLivePayload(store, live, ctx());
      payload.hour_point = latestHourPoint();
    } catch (err) {
      console.error('[monitorenergia] falha ao montar payload ao vivo:', err.message);
      return;
    }
    let frame;
    try { frame = 'data: ' + JSON.stringify(payload) + '\n\n'; }
    catch { return; }
    let wrote = false;
    for (const res of Array.from(sseClients)) {
      try {
        if (res.writableEnded || res.destroyed) { sseClients.delete(res); continue; }
        res.write(frame);
        wrote = true;
      } catch {
        sseClients.delete(res);
      }
    }
    if (wrote) {
      lastSseWriteAt = Date.now();
      if (liveReceivedAt) lastSseLiveStamp = liveReceivedAt;
    }
  }

  async function handleIngest(req, res) {
    if (!authorized(req, ingestToken)) {
      sendJson(res, 401, { ok: false, error: 'token invalido' });
      return;
    }
    let body;
    try {
      const raw = await readBody(req);
      body = raw ? JSON.parse(raw) : null;
    } catch (err) {
      sendJson(res, 400, { ok: false, error: 'json invalido: ' + err.message });
      return;
    }
    if (!body || typeof body !== 'object') {
      sendJson(res, 400, { ok: false, error: 'corpo vazio' });
      return;
    }
    if (body.kind === 'live') {
      if (!body.live || typeof body.live !== 'object') {
        sendJson(res, 400, { ok: false, error: 'live ausente' });
        return;
      }
      live = body.live;
      liveReceivedAt = Date.now();
      recordHourPoint(live);
      const today = dateKeyOf(nowFn());
      if (today !== diskDayRecorded && live.disk_free_gb != null) {
        recordDiskDay(db, today, live.disk_free_gb, live.disk_total_gb);
        diskDayRecorded = today;
      }
      if (!getMeta(db, 'started_at')) setMeta(db, 'started_at', localIso(nowFn()));
      sendJson(res, 200, { ok: true, kind: 'live' });
      broadcastLive();
      return;
    }
    if (body.kind === 'hours') {
      if (!Array.isArray(body.records)) {
        sendJson(res, 400, { ok: false, error: 'records ausente' });
        return;
      }
      const dates = new Set();
      let imported = 0;
      let failed = 0;
      for (const rec of body.records) {
        try {
          if (!rec || typeof rec !== 'object') { failed++; continue; }
          const source = rec.source || (rec.v === 1 ? 'legado' : 'coletor');
          const result = upsertHour(db, rec, source);
          dates.add(result.date);
          imported++;
        } catch (err) {
          failed++;
        }
      }
      const needTariff = [];
      for (const d of dates) {
        const t = getTariff(db, d);
        if (!t || t.origin !== 'celesc') needTariff.push(d);
      }
      if (needTariff.length) await ensureTariffsForDates(needTariff);
      sendJson(res, 200, { ok: true, kind: 'hours', imported, failed, dates: Array.from(dates) });
      return;
    }
    sendJson(res, 400, { ok: false, error: 'kind desconhecido' });
  }

  function handleApiLive(req, res) {
    const accept = String(req.headers['accept'] || '');
    if (accept.includes('text/event-stream')) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write('retry: 2000\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      res.on('error', () => sseClients.delete(res));
      try {
        const initial = livePayloadFull();
        res.write('data: ' + JSON.stringify(initial) + '\n\n');
        lastSseWriteAt = Date.now();
      } catch { /* proximo tick tenta */ }
      return;
    }
    try {
      sendJson(res, 200, livePayloadFull());
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  function handleHealth(res) {
    const today = dateKeyOf(nowFn());
    const tariff = getTariff(db, today);
    sendJson(res, 200, {
      status: 'ok',
      version: VERSION,
      started_at: getMeta(db, 'started_at'),
      server_started_at: serverStartedAt.toISOString(),
      hours: getHourCount(db),
      series_points: hourSeries.points.length,
      clients: sseClients.size,
      last_live_at: live && live.updated_at ? live.updated_at : null,
      live_age_s: live && live.updated_at ? Math.max(0, (nowFn().getTime() - new Date(live.updated_at).getTime()) / 1000) : null,
      tariff_today_date: today,
      tariff_today_rate: tariff ? tariff.final_rate_rspkwh : null,
      tariff_today_origin: tariff ? tariff.origin : null,
      tariff_today_flag: tariff ? tariff.flag_level : null,
      tariff_error: lastTariffError
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const method = req.method || 'GET';
      if (method === 'GET') {
        if (url.pathname === '/') {
          res.writeHead(302, { Location: '/energia' });
          res.end();
          return;
        }
        if (url.pathname === '/energia' || url.pathname === '/energia/') {
          try {
            const html = getPageHtml();
            sendText(res, 200, html, 'text/html; charset=utf-8');
          } catch (err) {
            sendText(res, 500, 'Falha ao gerar a pagina: ' + err.message, 'text/plain; charset=utf-8');
          }
          return;
        }
        if (url.pathname === '/turno.js') {
          const js = getStaticJs();
          if (js == null) sendText(res, 404, 'turno.js nao encontrado', 'text/plain; charset=utf-8');
          else sendText(res, 200, js, 'application/javascript; charset=utf-8');
          return;
        }
        if (url.pathname === '/api/state') {
          try {
            const state = buildModel(store, live, ctx());
            state.hour_series = seriesPayload();
            sendJson(res, 200, state);
          } catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
          }
          return;
        }
        if (url.pathname === '/api/live') {
          handleApiLive(req, res);
          return;
        }
        if (url.pathname === '/api/export.csv') {
          try {
            const range = url.searchParams.get('range') || 'all';
            const csv = buildCsv(store, range, live, ctx());
            res.writeHead(200, {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': 'attachment; filename="energia-por-hora.csv"',
              'Cache-Control': 'no-store',
              'Content-Length': Buffer.byteLength(csv)
            });
            res.end(csv);
          } catch (err) {
            sendJson(res, 500, { ok: false, error: err.message });
          }
          return;
        }
        if (url.pathname === '/health') {
          handleHealth(res);
          return;
        }
        sendJson(res, 404, { ok: false, error: 'nao encontrado' });
        return;
      }
      if (method === 'POST' && url.pathname === '/api/ingest') {
        await handleIngest(req, res);
        return;
      }
      sendJson(res, 405, { ok: false, error: 'metodo nao permitido' });
    } catch (err) {
      try { sendJson(res, 500, { ok: false, error: err.message }); } catch { }
    }
  });

  return {
    server,
    db,
    async listen(port = 8787, host = '0.0.0.0') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      sseTimer = setInterval(() => {
        if (closed || sseClients.size === 0) return;
        if (liveReceivedAt && liveReceivedAt !== lastSseLiveStamp) {
          broadcastLive();
        } else if (Date.now() - lastSseWriteAt > 15000) {
          for (const res of Array.from(sseClients)) {
            try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
          }
          lastSseWriteAt = Date.now();
        }
      }, 1000);
      tariffTimer = setInterval(() => { tariffTick().catch(() => {}); }, 60000);
      tariffTick().catch(() => {});
      return server.address();
    },
    async ensureTariffToday() {
      await tariffTick();
    },
    ensureTariff,
    ensureTariffsForDates,
    async refreshTariff(dateKey) {
      return ensureTariff(dateKey || dateKeyOf(nowFn()), { force: true });
    },
    getModel() {
      const state = buildModel(store, live, ctx());
      state.hour_series = seriesPayload();
      return state;
    },
    getLivePayload() { return livePayloadFull(); },
    setLive(l) { live = l; liveReceivedAt = Date.now(); recordHourPoint(l); },
    getHourSeries() { return seriesPayload(); },
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(sseTimer);
      clearInterval(tariffTimer);
      for (const res of Array.from(sseClients)) {
        try { res.end(); } catch { }
      }
      sseClients.clear();
      await new Promise(resolve => server.close(() => resolve()));
      closeDatabase(db);
    }
  };
}

// Sem INGEST_TOKEN, cria um na primeira execução e o reaproveita depois.
function savedToken(dataDir) {
  const file = path.join(dataDir, 'token.txt');
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { /* primeira execução */ }
  fs.mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(18).toString('base64url');
  fs.writeFileSync(file, token + '\n', { mode: 0o600 });
  return token;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dataDir = process.env.DATA_DIR || path.resolve('./data');
  const dbPath = process.env.DB_PATH || path.join(dataDir, 'monitor.db');
  const publicDir = process.env.PUBLIC_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'public');
  const port = Number(process.env.PORT || 8787);
  if (process.env.TZ) setTimeZone(process.env.TZ);
  const ingestToken = process.env.INGEST_TOKEN || savedToken(dataDir);
  const publicUrl = process.env.PUBLIC_URL || null;
  const tariffRate = Number(String(process.env.TARIFF_RSPKWH || '').replace(',', '.')) || 0;
  const tariffMode = tariffRate > 0 ? 'fixa' : process.env.TARIFF_MODE || 'nenhuma';
  const configOverrides = { tariff_mode: tariffMode };
  if (process.env.BUDGET_MONTH) configOverrides.budget_month = process.env.BUDGET_MONTH;
  if (process.env.ICMS_RATE) configOverrides.icms_rate = process.env.ICMS_RATE;
  if (process.env.BASE_W) configOverrides.base_w = process.env.BASE_W;
  const app = createMonitorServer({ dbPath, publicDir, publicUrl, ingestToken, configOverrides, tariffRate, tariffMode });
  const addr = await app.listen(port, process.env.HOST || '0.0.0.0');
  console.log(`[monitorenergia] ouvindo em ${addr.address}:${addr.port}, banco ${dbPath}, tarifa ${tariffMode}`);
  if (!process.env.INGEST_TOKEN) console.log(`[monitorenergia] token para informar no MonitorEnergia.exe: ${ingestToken}`);
  const shutdown = async () => {
    try { await app.close(); } catch { }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
