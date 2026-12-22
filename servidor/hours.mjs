// Uma hora fechada, do jeito que o coletor envia, no formato que o painel e o banco usam.
import { dateOfStart } from './time.mjs';

export function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function intOrZero(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function textOrNull(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

export function normalizeHour(record, defaultSource = 'coletor') {
  const hourStart = textOrNull(record.hour_start);
  if (!hourStart) throw new Error('hour_start ausente');
  const epoch = new Date(hourStart).getTime();
  if (Number.isNaN(epoch)) throw new Error('hour_start invalido: ' + hourStart);
  const samples = intOrZero(record.samples);
  const source = textOrNull(record.source) || defaultSource;
  const legacy = source === 'legado' || record.v === 1;
  const active = intOrZero(record.active_seconds);
  const idle = intOrZero(record.idle_seconds);
  const unknown = intOrZero(record.unknown_seconds);
  let state = textOrNull(record.state);
  if (!state && !legacy) {
    if (unknown > 0 && unknown >= active && unknown >= idle) state = 'unknown';
    else if (idle > active) state = 'idle';
    else if (active > 0) state = 'active';
  }
  return {
    hour_start: hourStart,
    hour_epoch: epoch,
    date: dateOfStart(hourStart),
    samples,
    partial: record.partial === true || record.partial === 1 || samples < 3600 ? 1 : 0,
    cpu_w: numOrNull(record.cpu_w),
    gpu_w: numOrNull(record.gpu_w),
    base_w: numOrNull(record.base_w),
    total_w: numOrNull(record.total_w),
    energy_kwh: numOrNull(record.energy_kwh) ?? 0,
    min_w: numOrNull(record.min_w),
    max_w: numOrNull(record.max_w),
    memory_avg_gb: numOrNull(record.ram_gb ?? record.memory_avg_gb),
    memory_max_gb: numOrNull(record.ram_max_gb ?? record.memory_max_gb),
    net_down_gb: numOrNull(record.net_down_gb),
    net_up_gb: numOrNull(record.net_up_gb),
    disk_read_gb: numOrNull(record.disk_read_gb),
    disk_write_gb: numOrNull(record.disk_write_gb),
    gpu_util_pct: numOrNull(record.gpu_util_pct),
    gpu_vram_gb: numOrNull(record.gpu_vram_gb),
    gpu_temp_c: numOrNull(record.gpu_temp_c),
    gpu_fan_pct: numOrNull(record.gpu_fan_pct),
    active_seconds: active,
    idle_seconds: idle,
    unknown_seconds: legacy ? 0 : unknown,
    active_kwh: numOrNull(record.active_kwh) ?? 0,
    idle_kwh: numOrNull(record.idle_kwh) ?? 0,
    unknown_kwh: numOrNull(record.unknown_kwh) ?? 0,
    state,
    source,
    saved_at: textOrNull(record.saved_at) || new Date(epoch).toISOString()
  };
}
