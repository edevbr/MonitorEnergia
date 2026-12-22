import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { computeDailyCost, round6 } from './celesc.mjs';
import { normalizeHour, numOrNull } from './hours.mjs';

export function nowIso() {
  return new Date().toISOString();
}

function textOrNull(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

export function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  seedDefaults(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hours (
      hour_start TEXT PRIMARY KEY,
      hour_epoch INTEGER NOT NULL,
      date TEXT NOT NULL,
      samples INTEGER NOT NULL DEFAULT 0,
      partial INTEGER NOT NULL DEFAULT 0,
      cpu_w REAL,
      gpu_w REAL,
      base_w REAL,
      total_w REAL,
      energy_kwh REAL NOT NULL DEFAULT 0,
      min_w REAL,
      max_w REAL,
      memory_avg_gb REAL,
      memory_max_gb REAL,
      net_down_gb REAL,
      net_up_gb REAL,
      disk_read_gb REAL,
      disk_write_gb REAL,
      gpu_util_pct REAL,
      gpu_vram_gb REAL,
      gpu_temp_c REAL,
      gpu_fan_pct REAL,
      active_seconds INTEGER NOT NULL DEFAULT 0,
      idle_seconds INTEGER NOT NULL DEFAULT 0,
      unknown_seconds INTEGER NOT NULL DEFAULT 0,
      active_kwh REAL NOT NULL DEFAULT 0,
      idle_kwh REAL NOT NULL DEFAULT 0,
      unknown_kwh REAL NOT NULL DEFAULT 0,
      state TEXT,
      source TEXT NOT NULL DEFAULT 'coletor',
      saved_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hours_date ON hours(date);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT,
      source TEXT
    );
    CREATE TABLE IF NOT EXISTS process_hours (
      hour_start TEXT NOT NULL,
      name TEXT NOT NULL,
      watts REAL,
      share REAL,
      ram_gb REAL,
      PRIMARY KEY (hour_start, name)
    );
    CREATE TABLE IF NOT EXISTS tariffs (
      date TEXT PRIMARY KEY,
      base_rate_rspkwh REAL,
      pis_pct REAL,
      cofins_pct REAL,
      icms_pct REAL,
      flag_level TEXT,
      flag_value_rsp100kwh REAL,
      flag_value_rspkwh REAL,
      flag_competence TEXT,
      final_rate_rspkwh REAL,
      resolution TEXT,
      valid_from TEXT,
      valid_to TEXT,
      tax_reference TEXT,
      source_url TEXT,
      flag_url TEXT,
      fetched_at TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT 'celesc'
    );
    CREATE TABLE IF NOT EXISTS disk_days (
      date TEXT PRIMARY KEY,
      free_gb REAL NOT NULL,
      total_gb REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS daily_costs (
      date TEXT PRIMARY KEY,
      kwh REAL NOT NULL DEFAULT 0,
      tariff_final_rspkwh REAL,
      cost_brl REAL,
      tariff_origin TEXT,
      calculated_at TEXT NOT NULL
    );
  `);
}

function seedDefaults(db) {
  const defaults = {
    schema_version: '2',
    budget_month: '60',
    icms_rate: '17',
    base_w: '29',
    consumer_class: 'B1'
  };
  const ins = db.prepare('INSERT OR IGNORE INTO config (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) ins.run(k, v);
  const metaIns = db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
  metaIns.run('schema_version', '2');
  metaIns.run('created_at', nowIso());
}

// O model.mjs lê por aqui. O memo dura até a próxima escrita no banco, para não refazer contas a cada segundo.
export function createStore(db) {
  const changes = db.prepare('SELECT total_changes() AS n');
  let seen = -1;
  const memo = new Map();
  return {
    memo(key, build) {
      const { n } = changes.get();
      if (n !== seen) { memo.clear(); seen = n; }
      if (!memo.has(key)) memo.set(key, build());
      return memo.get(key);
    },
    config: () => getConfig(db),
    startedAt: () => getMeta(db, 'started_at'),
    hours: () => listHours(db),
    dailyCosts: () => listDailyCosts(db),
    tariffs: () => listTariffs(db),
    tariff: date => getTariff(db, date),
    diskDays: () => listDiskDays(db),
    processesSince: date => listProcessHoursSince(db, date),
    latestProcesses: () => getLatestProcessHours(db)
  };
}

export function getConfig(db) {
  const rows = db.prepare('SELECT key, value FROM config').all();
  const obj = {};
  for (const r of rows) obj[r.key] = r.value;
  return {
    budget_month: Number(obj.budget_month ?? 60),
    icms_rate: Number(obj.icms_rate ?? 17),
    base_w: Number(obj.base_w ?? 29),
    consumer_class: obj.consumer_class || 'B1',
    tariff_mode: obj.tariff_mode || 'celesc'
  };
}

export function setConfigValue(db, key, value) {
  db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

export function setStartedAtIfEarlier(db, iso) {
  if (!iso) return;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return;
  const current = getMeta(db, 'started_at');
  if (!current) {
    setMeta(db, 'started_at', iso);
    return;
  }
  const cur = new Date(current);
  if (Number.isNaN(cur.getTime()) || d < cur) setMeta(db, 'started_at', iso);
}

export function addEvent(db, kind, detail = null, source = 'servidor') {
  try {
    db.prepare('INSERT INTO events (ts, kind, detail, source) VALUES (?, ?, ?, ?)')
      .run(new Date().toISOString(), kind, detail, source);
  } catch { /* eventos nunca derrubam a coleta */ }
}

export function upsertHour(db, record, defaultSource = 'coletor') {
  const hour = { ...normalizeHour(record, defaultSource), updated_at: nowIso() };
  const { hour_start: hourStart, date: dateKey } = hour;
  const columns = Object.keys(hour);
  db.prepare(`
    INSERT INTO hours (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
    ON CONFLICT(hour_start) DO UPDATE SET ${columns.slice(1).map(c => `${c} = excluded.${c}`).join(', ')}
  `).run(...Object.values(hour));

  if (Array.isArray(record.processes)) {
    db.prepare('DELETE FROM process_hours WHERE hour_start = ?').run(hourStart);
    const pIns = db.prepare('INSERT OR REPLACE INTO process_hours (hour_start, name, watts, share, ram_gb) VALUES (?, ?, ?, ?, ?)');
    for (const p of record.processes.slice(0, 12)) {
      if (!p || !p.name) continue;
      pIns.run(hourStart, String(p.name), numOrNull(p.watts) ?? 0, numOrNull(p.share) ?? 0, numOrNull(p.ram_gb) ?? 0);
    }
  }

  const cost = recomputeDailyCost(db, dateKey);
  setStartedAtIfEarlier(db, hourStart);
  return { date: dateKey, cost };
}

export function recomputeDailyCost(db, dateKey) {
  const row = db.prepare('SELECT COALESCE(SUM(energy_kwh), 0) AS kwh FROM hours WHERE date = ?').get(dateKey);
  const kwh = row ? Number(row.kwh) || 0 : 0;
  const tariff = getTariff(db, dateKey);
  let cost = null;
  let rate = null;
  if (tariff && Number.isFinite(Number(tariff.final_rate_rspkwh))) {
    rate = Number(tariff.final_rate_rspkwh);
    cost = computeDailyCost(kwh, rate);
  }
  const now = nowIso();
  db.prepare(`
    INSERT INTO daily_costs (date, kwh, tariff_final_rspkwh, cost_brl, tariff_origin, calculated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      kwh = excluded.kwh,
      tariff_final_rspkwh = excluded.tariff_final_rspkwh,
      cost_brl = excluded.cost_brl,
      tariff_origin = excluded.tariff_origin,
      calculated_at = excluded.calculated_at
  `).run(dateKey, round6(kwh), rate, cost, tariff ? tariff.origin : null, now);
  return { date: dateKey, kwh: round6(kwh), tariff_final_rspkwh: rate, cost_brl: cost, tariff_origin: tariff ? tariff.origin : null };
}

export function getTariff(db, dateKey) {
  return db.prepare('SELECT * FROM tariffs WHERE date = ?').get(dateKey) || null;
}

export function getLatestTariff(db, upToDateKey = null) {
  if (upToDateKey) return db.prepare('SELECT * FROM tariffs WHERE date <= ? ORDER BY date DESC LIMIT 1').get(upToDateKey) || null;
  return db.prepare('SELECT * FROM tariffs ORDER BY date DESC LIMIT 1').get() || null;
}

export function upsertTariff(db, tariff) {
  if (!tariff || !tariff.date) throw new Error('tarifa sem data');
  const fetchedAt = tariff.fetched_at || nowIso();
  const origin = tariff.origin || 'celesc';
  db.prepare(`
    INSERT INTO tariffs (
      date, base_rate_rspkwh, pis_pct, cofins_pct, icms_pct,
      flag_level, flag_value_rsp100kwh, flag_value_rspkwh, flag_competence,
      final_rate_rspkwh, resolution, valid_from, valid_to, tax_reference,
      source_url, flag_url, fetched_at, origin
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      base_rate_rspkwh = excluded.base_rate_rspkwh,
      pis_pct = excluded.pis_pct,
      cofins_pct = excluded.cofins_pct,
      icms_pct = excluded.icms_pct,
      flag_level = excluded.flag_level,
      flag_value_rsp100kwh = excluded.flag_value_rsp100kwh,
      flag_value_rspkwh = excluded.flag_value_rspkwh,
      flag_competence = excluded.flag_competence,
      final_rate_rspkwh = excluded.final_rate_rspkwh,
      resolution = excluded.resolution,
      valid_from = excluded.valid_from,
      valid_to = excluded.valid_to,
      tax_reference = excluded.tax_reference,
      source_url = excluded.source_url,
      flag_url = excluded.flag_url,
      fetched_at = excluded.fetched_at,
      origin = excluded.origin
  `).run(
    tariff.date,
    numOrNull(tariff.base_rate_rspkwh), numOrNull(tariff.pis_pct), numOrNull(tariff.cofins_pct), numOrNull(tariff.icms_pct),
    textOrNull(tariff.flag_level), numOrNull(tariff.flag_value_rsp100kwh), numOrNull(tariff.flag_value_rspkwh), textOrNull(tariff.flag_competence),
    numOrNull(tariff.final_rate_rspkwh), textOrNull(tariff.resolution), textOrNull(tariff.valid_from), textOrNull(tariff.valid_to), textOrNull(tariff.tax_reference),
    textOrNull(tariff.source_url), textOrNull(tariff.flag_url), fetchedAt, origin
  );
  recomputeDailyCost(db, tariff.date);
  return getTariff(db, tariff.date);
}

export function listTariffs(db) {
  return db.prepare('SELECT * FROM tariffs ORDER BY date ASC').all();
}

export function listDailyCosts(db) {
  return db.prepare('SELECT * FROM daily_costs ORDER BY date ASC').all();
}

export function listHours(db) {
  return db.prepare('SELECT * FROM hours ORDER BY hour_epoch ASC').all();
}

export function getProcessHours(db, hourStart) {
  return db.prepare('SELECT name, watts, share, ram_gb FROM process_hours WHERE hour_start = ? ORDER BY watts DESC').all(hourStart);
}

export function listProcessHoursSince(db, dateKey) {
  return db.prepare(`
    SELECT p.hour_start, p.name, p.watts FROM process_hours p
    JOIN hours h ON h.hour_start = p.hour_start WHERE h.date >= ?
  `).all(dateKey);
}

// Guarda a primeira leitura de espaço livre de cada dia, para comparar quedas.
export function recordDiskDay(db, dateKey, freeGb, totalGb) {
  if (numOrNull(freeGb) == null || !(Number(totalGb) > 0)) return;
  db.prepare('INSERT OR IGNORE INTO disk_days (date, free_gb, total_gb) VALUES (?, ?, ?)').run(dateKey, Number(freeGb), Number(totalGb));
}

export function listDiskDays(db) {
  return db.prepare('SELECT date, free_gb, total_gb FROM disk_days ORDER BY date ASC').all();
}

export function getLatestProcessHours(db) {
  const last = db.prepare('SELECT hour_start FROM hours ORDER BY hour_epoch DESC LIMIT 1').get();
  if (!last) return [];
  return getProcessHours(db, last.hour_start);
}

export function getHourCount(db) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM hours').get();
  return row ? Number(row.n) : 0;
}

export function closeDatabase(db) {
  try { db.close(); } catch { }
}
