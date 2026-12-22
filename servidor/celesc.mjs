export const CELESC_TARIFF_URL = 'https://www.celesc.com.br/tarifas-de-energia';
export const ANEEL_FLAG_URL = 'https://dadosabertos.aneel.gov.br/dataset/7f43a020-6dc5-44b8-80b4-d97eaa94436c/resource/0591b8f6-fe54-437b-b72b-1aa2efd46e42/download/bandeira-tarifaria-acionamento.csv';
export const CELESC_FLAG_VALUES_URL = 'https://www.celesc.com.br/bandeiras-tarifarias';

const MONTHS = {
  janeiro: 1, fevereiro: 2, marco: 3, março: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12
};

export function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

export function parseDecimalBr(input) {
  if (input == null) throw new Error('valor decimal ausente');
  let text = String(input).replace(/%/g, '').replace(/\u00a0/g, ' ').trim();
  text = text.replace(/[R$\s]/g, '');
  if (!text) throw new Error('valor decimal vazio');
  // Formato pt-BR: ponto opcional para milhar e virgula decimal.
  if (text.includes(',')) {
    text = text.replace(/\./g, '').replace(',', '.');
  }
  const n = Number(text);
  if (!Number.isFinite(n)) throw new Error('valor decimal invalido: ' + input);
  return n;
}

export function stripHtml(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&ordm;/gi, 'º')
    .replace(/&ordf;/gi, 'ª')
    .replace(/&ccedil;/gi, 'ç')
    .replace(/&atilde;/gi, 'ã')
    .replace(/&aacute;/gi, 'á')
    .replace(/&eacute;/gi, 'é')
    .replace(/&iacute;/gi, 'í')
    .replace(/&oacute;/gi, 'ó')
    .replace(/&uacute;/gi, 'ú')
    .replace(/\s+/g, ' ')
    .trim();
}

function shiftDateKey(dateKey, days) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function localDateKey(date = new Date()) {
  // O servidor roda em America/Sao_Paulo; usar componentes locais.
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parsePortugueseDate(day, monthName, year) {
  const month = MONTHS[String(monthName).toLowerCase()];
  if (!month) throw new Error('mes invalido: ' + monthName);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function parseCelescTariffHtml(html, date = new Date()) {
  const text = stripHtml(html);
  const resolutionMatch = text.match(/Resolu[\u00e7c][\u00e3a]o\s+Homologat[\u00f3o]ria\s+n[\u00ba\u00b0o]?\s*([\d.]+)/i);
  const validityMatch = text.match(/vigoram\s+de\s+(\d{1,2})\s+de\s+([a-zA-Z\u00e7\u00e3]+)\s+de\s+(\d{4})\s+a\s+(\d{1,2})\s+de\s+([a-zA-Z\u00e7\u00e3]+)\s+de\s+(\d{4})/i);
  const baseMatch = text.match(/Tarifa\s+Convencional\s*-\s*Grupo\s+B\s*\(sem\s+tributos\)[\s\S]*?B1\s+Residencial\s+Normal\s+([\d.,]+)/i);
  if (!resolutionMatch) throw new Error('Resolucao Homologatoria nao encontrada na pagina da Celesc');
  if (!validityMatch) throw new Error('Vigencia da tarifa nao encontrada na pagina da Celesc');
  if (!baseMatch) throw new Error('Tarifa B1 Residencial Normal nao encontrada na pagina da Celesc');
  const baseRate = parseDecimalBr(baseMatch[1]);
  const validFrom = parsePortugueseDate(validityMatch[1], validityMatch[2], validityMatch[3]);
  const validTo = parsePortugueseDate(validityMatch[4], validityMatch[5], validityMatch[6]);

  const taxIndex = text.toLowerCase().indexOf('al\u00edquotas de tributos');
  if (taxIndex < 0) throw new Error('Tabela de tributos nao encontrada na pagina da Celesc');
  const taxText = text.slice(taxIndex, taxIndex + 2500);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = String(date.getFullYear());
  const ref = `${month}/${year}`;
  let taxMatch = taxText.match(new RegExp(`${month}/${year}\\s+([\\d,]+)%\\s+([\\d,]+)%`, 'i'));
  if (!taxMatch) {
    // Ultimo recurso: primeira linha da tabela (mais recente), mantendo a referencia usada.
    const rows = [...taxText.matchAll(/(\d{2}\/\d{4})\s+([\d,]+)%\s+([\d,]+)%/g)];
    if (!rows.length) throw new Error('Aliquotas de PIS e COFINS nao encontradas');
    taxMatch = rows[0];
  }
  const taxReferenceMatch = taxText.match(new RegExp(`${month}/${year}\\s+([\\d,]+)%\\s+([\\d,]+)%`, 'i'));
  let taxReference = ref;
  let pis;
  let cofins;
  if (taxReferenceMatch) {
    pis = parseDecimalBr(taxReferenceMatch[1]);
    cofins = parseDecimalBr(taxReferenceMatch[2]);
  } else {
    const rows = [...taxText.matchAll(/(\d{2}\/\d{4})\s+([\d,]+)%\s+([\d,]+)%/g)];
    taxReference = rows[0][1];
    pis = parseDecimalBr(rows[0][2]);
    cofins = parseDecimalBr(rows[0][3]);
  }
  return {
    base_rate_rspkwh: baseRate,
    pis_pct: pis,
    cofins_pct: cofins,
    resolution: resolutionMatch[1],
    valid_from: validFrom,
    valid_to: validTo,
    tax_reference: taxReference
  };
}

export function parseAneelFlagCsv(csvText, date = new Date()) {
  const lines = String(csvText).replace(/^\ufeff/, '').split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) throw new Error('CSV de bandeiras da ANEEL vazio');
  const splitLine = (line) => line.split(';').map(s => s.trim().replace(/^"(.*)"$/, '$1').trim());
  const header = splitLine(lines[0]);
  const idxDate = header.findIndex(h => /DatCompetencia/i.test(h));
  const idxFlag = header.findIndex(h => /NomBandeiraAcionada/i.test(h));
  const idxValue = header.findIndex(h => /VlrAdicionalBandeira/i.test(h));
  if (idxDate < 0 || idxFlag < 0 || idxValue < 0) throw new Error('Colunas de bandeiras da ANEEL nao encontradas');
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const targetMonth = `${y}-${m}-01`;
  let chosen = null;
  for (let i = 1; i < lines.length; i++) {
    const cols = splitLine(lines[i]);
    if (cols.length <= Math.max(idxDate, idxFlag, idxValue)) continue;
    const competence = cols[idxDate];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(competence)) continue;
    if (competence <= targetMonth) {
      if (!chosen || competence > chosen.competence) {
        chosen = { competence, flag: cols[idxFlag], value: cols[idxValue] };
      }
    }
  }
  if (!chosen) throw new Error('Bandeira vigente nao encontrada no CSV da ANEEL');
  const flagRaw = chosen.flag.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let flagLevel = 'verde';
  if (flagRaw.includes('amarel')) flagLevel = 'amarela';
  else if (flagRaw.includes('vermelha') && (flagRaw.includes('p1') || flagRaw.includes('patamar 1') || flagRaw.endsWith(' 1'))) flagLevel = 'vermelha1';
  else if (flagRaw.includes('vermelha') && (flagRaw.includes('p2') || flagRaw.includes('patamar 2') || flagRaw.endsWith(' 2'))) flagLevel = 'vermelha2';
  else if (flagRaw.includes('vermelha')) flagLevel = 'vermelha1';
  else if (flagRaw.includes('verde')) flagLevel = 'verde';
  const perMwh = parseDecimalBr(chosen.value);
  return {
    competence: chosen.competence,
    flag_level: flagLevel,
    flag_label: chosen.flag,
    flag_value_rsp100kwh: round6(perMwh / 10),
    flag_value_rspkwh: round6(perMwh / 1000)
  };
}

export function isValidForDate(tariff, dateKey) {
  return !!tariff && tariff.valid_from <= dateKey && dateKey <= tariff.valid_to;
}

export function computeFinalRate(tariff, config = {}) {
  const icms = Number.isFinite(Number(config.icms_rate)) ? Number(config.icms_rate) : 17;
  const pis = Number(tariff.pis_pct) || 0;
  const cofins = Number(tariff.cofins_pct) || 0;
  const base = Number(tariff.base_rate_rspkwh);
  const flagPerKwh = Number(tariff.flag_value_rspkwh) || 0;
  if (!(base > 0)) throw new Error('Tarifa base invalida');
  if (!(icms >= 0 && icms < 100)) throw new Error('ICMS invalido');
  if (!(pis >= 0 && cofins >= 0 && pis + cofins < 100)) throw new Error('PIS/COFINS invalidos');
  const factor = ((100 - pis - cofins) / 100) * ((100 - icms) / 100);
  const finalRate = (base + flagPerKwh) / factor;
  return round6(finalRate);
}

export function computeDailyCost(kwh, finalRate) {
  if (!Number.isFinite(kwh)) return null;
  if (!Number.isFinite(finalRate)) return null;
  return round6(kwh * finalRate);
}

async function fetchText(url, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0 MonitorEnergia/2 (+local)', 'accept': 'text/html,text/csv;q=0.9,*/*;q=0.8' },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} em ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOfficialTariff(dateKey, config = {}, fetchImpl) {
  const date = new Date(dateKey + 'T12:00:00-03:00');
  if (Number.isNaN(date.getTime())) throw new Error('Data invalida: ' + dateKey);
  const getText = fetchImpl || fetchText;
  const [tariffHtml, flagCsv] = await Promise.all([
    getText(CELESC_TARIFF_URL),
    getText(ANEEL_FLAG_URL)
  ]);
  const tariff = parseCelescTariffHtml(tariffHtml, date);
  const flag = parseAneelFlagCsv(flagCsv, date);
  const tariffData = {
    date: dateKey,
    base_rate_rspkwh: tariff.base_rate_rspkwh,
    pis_pct: tariff.pis_pct,
    cofins_pct: tariff.cofins_pct,
    icms_pct: Number.isFinite(Number(config.icms_rate)) ? Number(config.icms_rate) : 17,
    flag_level: flag.flag_level,
    flag_value_rsp100kwh: flag.flag_value_rsp100kwh,
    flag_value_rspkwh: flag.flag_value_rspkwh,
    flag_competence: flag.competence,
    resolution: tariff.resolution,
    valid_from: tariff.valid_from,
    valid_to: tariff.valid_to,
    tax_reference: tariff.tax_reference,
    source_url: CELESC_TARIFF_URL,
    flag_url: ANEEL_FLAG_URL
  };
  tariffData.final_rate_rspkwh = computeFinalRate(tariffData, config);
  return tariffData;
}

// Mantem uma funcao util para testes e para a API state.
export function shiftDate(dateKey, days) {
  return shiftDateKey(dateKey, days);
}
