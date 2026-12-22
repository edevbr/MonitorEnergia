import test from "node:test";
import assert from "node:assert/strict";
import { validateProfile, compareProfiles } from "./validar-pcs.mjs";

const pc = (extra = {}) => ({
  id: "meu-pc", nome: "Meu PC", autor: "alguem", quando: { cpu: "Ryzen 5 5600", gpu: "RX 6600" },
  sensores: { cpu_w: ["Package"], gpu_w: ["GPU Package"] }, base_w: 25,
  testado: { windows: "11", data: "2026-12-22", observacoes: "Conferido com medidor de tomada." }, ...extra
});

test("perfil completo é aceito", () => assert.deepEqual(validateProfile("meu-pc.json", pc()), []));

test("recusa nome de arquivo diferente, campo inventado e regra que vale para todos", () => {
  assert.equal(validateProfile("outro.json", pc()).length, 1);
  assert.equal(validateProfile("meu-pc.json", pc({ extra: 1 })).length, 1);
  assert.equal(validateProfile("meu-pc.json", pc({ quando: {} })).length, 1);
  assert.equal(validateProfile("meu-pc.json", pc({ sensores: { cpu_w: "Package" } })).length, 1);
});

test("acrescentar PC e sensor passa", () => {
  const now = { "meu-pc.json": pc({ sensores: { cpu_w: ["Package", "PPT"], gpu_w: ["GPU Package"] } }), "novo.json": pc({ id: "novo", quando: { cpu: "i5-12400F" } }) };
  assert.deepEqual(compareProfiles({ "meu-pc.json": pc() }, now), []);
});

test("remover PC, tirar sensor ou restringir a regra falha", () => {
  const before = { "meu-pc.json": pc() };
  assert.match(compareProfiles(before, {})[0], /não pode ser removido/);
  assert.match(compareProfiles(before, { "meu-pc.json": pc({ sensores: { cpu_w: ["Package"] } }) })[0], /perdeu GPU Package/);
  assert.match(compareProfiles(before, { "meu-pc.json": pc({ quando: { cpu: "Ryzen 5 5600X", gpu: "RX 6600" } }) })[0], /mais restrito/);
  assert.match(compareProfiles(before, { "meu-pc.json": pc({ quando: { cpu: "Ryzen 5 5600", gpu: "RX 6600", modelo: "Dell" } }) })[0], /mais restrito/);
  assert.deepEqual(compareProfiles(before, { "meu-pc.json": pc({ quando: { cpu: "Ryzen 5 5600" } }) }), []);
});

test("dois perfis para o mesmo PC falham", () => {
  assert.equal(compareProfiles({}, { "a.json": pc(), "b.json": pc() }).length, 1);
});
