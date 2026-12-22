import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCelescTariffHtml, parseAneelFlagCsv, computeFinalRate, computeDailyCost,
  isValidForDate
} from '../celesc.mjs';

const celescFixture = `
<div>
  <p>Confira nossas tarifas vigentes, estabelecidas pela Aneel na Resolução Homologatória nº 3602, de 18 de agosto de 2026.
  Essas tarifas vigoram de 22 de agosto de 2026 a 21 de agosto de 2027.</p>
  <table>
    <tr><td colspan="3"><h4><strong>Tarifa Convencional - Grupo B (sem tributos)</strong></h4></td></tr>
    <tr><td><strong>Subgrupos</strong></td><td><strong>Classificação</strong></td><td><strong>Energia R$/kWh</strong></td></tr>
    <tr><td>B1</td><td>Residencial Normal</td><td>0,75975</td></tr>
    <tr><td>&nbsp;</td><td>Residencial Baixa Renda</td><td>0,57518</td></tr>
    <tr><td>B2</td><td>Rural, não cooperativa</td><td>0,75975</td></tr>
  </table>
  <table>
    <tr><td colspan="3"><h4><strong>Alíquotas de tributos</strong></h4></td></tr>
    <tr><td><strong>Referência</strong></td><td><strong>PIS</strong></td><td><strong>COFINS</strong></td></tr>
    <tr><td>12/2026</td><td>0,44%</td><td>2,03%</td></tr>
    <tr><td>11/2026</td><td>0,11%</td><td>0,53%</td></tr>
  </table>
</div>`;

const aneelFixture = `"DatGeracaoConjuntoDados";"DatCompetencia";"NomBandeiraAcionada";"VlrAdicionalBandeira"
"2026-12-14";"2026-08-01";"Amarela";"18,85"
"2026-12-14";"2026-11-01";"Verde";",00"
"2026-12-14";"2026-12-01";"Verde";",00"
"2025-01-10";"2025-01-01";"Vermelha P2";"78,77"`;

test('extrai tarifa B1, tributos e vigencia da pagina da Celesc', () => {
  const parsed = parseCelescTariffHtml(celescFixture, new Date(2026, 11, 16, 12));
  assert.equal(parsed.base_rate_rspkwh, 0.75975);
  assert.equal(parsed.pis_pct, 0.44);
  assert.equal(parsed.cofins_pct, 2.03);
  assert.equal(parsed.resolution, '3602');
  assert.equal(parsed.valid_from, '2026-08-22');
  assert.equal(parsed.valid_to, '2027-08-21');
  assert.equal(parsed.tax_reference, '12/2026');
});

test('extrai bandeira vigente do CSV oficial da ANEEL', () => {
  const dec = parseAneelFlagCsv(aneelFixture, new Date(2026, 11, 16, 12));
  assert.equal(dec.flag_level, 'verde');
  assert.equal(dec.flag_value_rsp100kwh, 0);
  const aug = parseAneelFlagCsv(aneelFixture, new Date(2026, 7, 15, 12));
  assert.equal(aug.flag_level, 'amarela');
  assert.equal(aug.flag_value_rsp100kwh, 1.885);
  const jan = parseAneelFlagCsv(aneelFixture, new Date(2025, 0, 15, 12));
  assert.equal(jan.flag_level, 'vermelha2');
  assert.equal(jan.flag_value_rsp100kwh, 7.877);
});

test('aplica a formula tributaria da Celesc e o acrescimo de bandeira', () => {
  const base = { base_rate_rspkwh: 0.75975, pis_pct: 0.44, cofins_pct: 2.03, flag_value_rspkwh: 0 };
  assert.equal(computeFinalRate(base, { icms_rate: 17 }), 0.938543);
  assert.equal(computeFinalRate(base, { icms_rate: 12 }), 0.885217);
  const yellow = { ...base, flag_value_rspkwh: 0.01885 };
  assert.equal(computeFinalRate(yellow, { icms_rate: 17 }), 0.961829);
  assert.equal(computeDailyCost(1, 0.938543), 0.938543);
  assert.equal(computeDailyCost(2.5, 1.036), 2.59);
});

test('valida vigencia e rejeita valores invalidos', () => {
  const t = { valid_from: '2026-08-22', valid_to: '2027-08-21' };
  assert.equal(isValidForDate(t, '2026-12-16'), true);
  assert.equal(isValidForDate(t, '2027-08-22'), false);
  assert.throws(() => computeFinalRate({ base_rate_rspkwh: 0, pis_pct: 0, cofins_pct: 0 }, {}));
  assert.throws(() => parseCelescTariffHtml('<html><body>sem tarifa</body></html>', new Date(2026, 11, 16)));
});
