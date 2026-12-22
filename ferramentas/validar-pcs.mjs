// Confere os perfis de PC em coletor/pcs.
//   node ferramentas/validar-pcs.mjs                 valida o formato
//   node ferramentas/validar-pcs.mjs --base main     também garante que nenhum PC foi removido ou restringido
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";

const WHEN = ["cpu", "gpu", "placa_mae", "modelo"];
const SENSORS = ["cpu_w", "gpu_w", "gpu_uso", "gpu_memoria_usada", "gpu_memoria_total", "gpu_temperatura", "gpu_ventoinha"];
const FIELDS = ["id", "nome", "autor", "quando", "gpu", "sensores", "base_w", "testado"];
const isText = value => typeof value === "string" && value.trim() !== "";
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function validateProfile(file, profile) {
  const errors = [];
  const fail = message => errors.push(`${file}: ${message}`);
  if (!isObject(profile)) return [`${file}: precisa ser um objeto JSON`];
  for (const key of Object.keys(profile)) if (!FIELDS.includes(key)) fail(`campo desconhecido "${key}"`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(profile.id ?? "")) fail("id só aceita minúsculas, números e hífen");
  else if (`${profile.id}.json` !== file) fail(`o arquivo precisa se chamar ${profile.id}.json`);
  for (const key of ["nome", "autor"]) if (!isText(profile[key])) fail(`falta "${key}"`);
  if (profile.autor === "seu-usuario-do-github") fail("troque o autor pelo seu usuário do GitHub");
  if (profile.gpu !== undefined && typeof profile.gpu !== "string") fail("gpu precisa ser texto");

  if (!isObject(profile.quando)) fail('falta "quando"');
  else {
    if (profile.id !== "generico" && Object.keys(profile.quando).length === 0) fail('"quando" vazio valeria para qualquer PC; só o generico pode');
    for (const [key, value] of Object.entries(profile.quando)) {
      if (!WHEN.includes(key)) fail(`"quando.${key}" não existe; use ${WHEN.join(", ")}`);
      else if (!isText(value) || value.trim().length < 3) fail(`"quando.${key}" precisa de um texto com 3 letras ou mais`);
    }
  }
  if (!isObject(profile.sensores)) fail('falta "sensores"');
  else {
    if (!profile.sensores.cpu_w && !profile.sensores.gpu_w) fail("informe ao menos cpu_w ou gpu_w");
    for (const [key, value] of Object.entries(profile.sensores)) {
      if (!SENSORS.includes(key)) fail(`"sensores.${key}" não existe; use ${SENSORS.join(", ")}`);
      else if (!Array.isArray(value) || !value.length || !value.every(isText)) fail(`"sensores.${key}" precisa ser uma lista de nomes`);
    }
  }
  if (typeof profile.base_w !== "number" || !(profile.base_w >= 0 && profile.base_w <= 500)) fail("base_w precisa ser um número de 0 a 500");
  const tested = profile.testado;
  if (!isObject(tested) || !isText(tested.windows) || !/^\d{4}-\d{2}-\d{2}$/.test(tested.data ?? "") || !isText(tested.observacoes))
    fail("testado precisa de windows, data (AAAA-MM-DD) e observacoes");
  else if (tested.observacoes.startsWith("Conte como você")) fail("escreva em testado.observacoes como você conferiu os valores");
  return errors;
}

// Um PC que funcionava precisa continuar funcionando: nada some e nada fica mais restrito.
export function compareProfiles(before, after) {
  const errors = [];
  for (const [file, old] of Object.entries(before)) {
    const now = after[file];
    if (!now) { errors.push(`${file}: este PC já era suportado e não pode ser removido`); continue; }
    if (now.id !== old.id) errors.push(`${file}: o id não pode mudar`);
    for (const [key, value] of Object.entries(now.quando ?? {})) {
      const previous = old.quando?.[key];
      if (previous === undefined || !previous.toLowerCase().includes(String(value).toLowerCase()))
        errors.push(`${file}: "quando.${key}" ficou mais restrito; crie um perfil novo em vez de mudar este`);
    }
    for (const [key, names] of Object.entries(old.sensores ?? {})) {
      const missing = names.filter(name => !now.sensores?.[key]?.includes(name));
      if (missing.length) errors.push(`${file}: "sensores.${key}" perdeu ${missing.join(", ")}`);
    }
  }
  // Duas regras idênticas empatam e uma delas nunca seria usada.
  const seen = new Map();
  for (const [file, profile] of Object.entries(after)) {
    const rule = JSON.stringify(Object.entries(profile.quando ?? {}).map(([k, v]) => [k, String(v).toLowerCase()]).sort());
    if (seen.has(rule)) errors.push(`${file}: vale para o mesmo PC que ${seen.get(rule)}`);
    seen.set(rule, file);
  }
  return errors;
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const dir = join(root, "coletor", "pcs");
  const errors = [], after = {};
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) { errors.push(`${file}: só arquivos .json aqui`); continue; }
    try { after[file] = JSON.parse(readFileSync(join(dir, file), "utf8")); }
    catch (error) { errors.push(`${file}: JSON inválido (${error.message})`); continue; }
    errors.push(...validateProfile(file, after[file]));
  }
  if (!after["generico.json"]) errors.push("generico.json: é o que atende os PCs sem perfil e não pode faltar");

  const before = {};
  const at = process.argv.indexOf("--base");
  if (at > 0) {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    const base = process.argv[at + 1];
    for (const path of git("ls-tree", "--name-only", base, "coletor/pcs/").split("\n").filter(Boolean))
      before[path.split("/").pop()] = JSON.parse(git("show", `${base}:${path}`));
  }
  if (!errors.length || at > 0) errors.push(...compareProfiles(before, after));
  for (const error of errors) console.error(error);
  if (errors.length) process.exit(1);
  console.log(`${Object.keys(after).length} perfis de PC válidos.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
