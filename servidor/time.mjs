// Datas no fuso de quem mede. O servidor usa a variável TZ; o painel local usa o fuso do navegador.
const pad = n => String(n).padStart(2, '0');

let format;
export function setTimeZone(timeZone) {
  format = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
}
setTimeZone('America/Sao_Paulo');

export function localParts(date) {
  const p = {};
  for (const part of format.formatToParts(date)) p[part.type] = Number(part.value);
  return { ...p, dateKey: `${p.year}-${pad(p.month)}-${pad(p.day)}` };
}

function offsetMs(date) {
  const p = localParts(date);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

export function dateKeyOf(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : localParts(date).dateKey;
}

export function localIso(date = new Date()) {
  const p = localParts(date);
  const minutes = Math.round(offsetMs(date) / 60000);
  const abs = Math.abs(minutes);
  return `${p.dateKey}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${minutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const dayStarts = new Map();
export function dayStartMs(dateKey) {
  const cacheKey = format.resolvedOptions().timeZone + dateKey;
  if (!dayStarts.has(cacheKey)) {
    const utc = Date.parse(`${dateKey}T00:00:00Z`);
    // A segunda conta acerta os dias em que o horário de verão começa ou termina.
    const guess = utc - offsetMs(new Date(utc));
    if (dayStarts.size > 5000) dayStarts.clear();
    dayStarts.set(cacheKey, utc - offsetMs(new Date(guess)));
  }
  return dayStarts.get(cacheKey);
}

export function shiftDate(dateKey, days) {
  return new Date(Date.parse(`${dateKey}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

// hour_start já vem no fuso local de quem coletou, então basta ler o texto.
export const hourOfStart = hourStart => Number(hourStart.slice(11, 13));
export const dateOfStart = hourStart => hourStart.slice(0, 10);
