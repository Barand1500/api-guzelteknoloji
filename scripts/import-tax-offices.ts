/**
 * Vergi daireleri → MySQL (tax-offices)
 * Alanlar: name, code, city, district, province
 *
 * Varsayılan kaynak (indirmenize gerek yok):
 *   https://raw.githubusercontent.com/yemreeke/vergi_daireleri/main/vergi_daireleri.json
 *   (GİB listesinden türetilmiş ~1046 kayıt, 2023)
 *
 * Kullanım (API sunucusunda, .env yanında):
 *   npm run db:import-tax-offices
 *   npm run db:import-tax-offices -- --clear
 *   npm run db:import-tax-offices -- /yol/vergi.csv
 *   npm run db:import-tax-offices -- /yol/vergi_daireleri.json
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { getSchema } from "../src/backend/categories.js";
import { identifier, pool } from "../src/backend/database.js";
import { ensureTahsilatResource } from "../src/backend/tahsilatCatalog.js";

const DEFAULT_JSON_URL =
  "https://raw.githubusercontent.com/yemreeke/vergi_daireleri/main/vergi_daireleri.json";

function trKey(value: string) {
  return value
    .trim()
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function titleTr(value: string) {
  const t = value.trim();
  if (!t) return "";
  // "ADANA" / "AFYONKARAHİSAR" → Adana / Afyonkarahisar
  return t
    .split(/\s+/)
    .map((w) => {
      const lower = w.toLocaleLowerCase("tr-TR");
      return lower.charAt(0).toLocaleUpperCase("tr-TR") + lower.slice(1);
    })
    .join(" ");
}

function detectDelimiter(headerLine: string): "," | ";" {
  const semi = (headerLine.match(/;/g) || []).length;
  const comma = (headerLine.match(/,/g) || []).length;
  return semi > comma ? ";" : ",";
}

function parseDelimited(text: string, delimiter: "," | ";"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

function normHeader(value: string) {
  return trKey(value).replace(/\s+/g, " ");
}

function pickIndex(headers: string[], aliases: string[]): number {
  const wanted = aliases.map(normHeader);
  for (let i = 0; i < headers.length; i++) {
    if (wanted.includes(normHeader(headers[i] || ""))) return i;
  }
  return -1;
}

type Office = { name: string; code: string; city: string; district: string };

function fromGithubJson(raw: unknown): Office[] {
  if (!Array.isArray(raw)) throw new Error("JSON dizi olmalı");
  const out: Office[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const name = String(r.daire || r.name || r.adi || "").trim();
    const city = String(r.il || r.city || r.province || "").trim();
    const district = String(r.ilce || r["ilçe"] || r.district || "").trim() || "Merkez";
    const codeRaw = r.muhbir_kodu ?? r.code ?? r.kod ?? "";
    const code = String(codeRaw ?? "").replace(/\D/g, "");
    if (!name || !city) continue;
    // Kodsuz şube satırlarını atla
    if (!code || code === "0") continue;
    out.push({
      name,
      code,
      city: titleTr(city),
      district: titleTr(district),
    });
  }
  return out;
}

function fromCsv(text: string): Office[] {
  const first = text.split(/\r?\n/, 1)[0] || "";
  const delimiter = detectDelimiter(first);
  const matrix = parseDelimited(text.replace(/^\uFEFF/, ""), delimiter);
  if (matrix.length < 2) throw new Error("CSV boş");
  const headers = matrix[0].map((h) => String(h || "").trim());
  const iName = pickIndex(headers, [
    "vergi dairesi",
    "daire",
    "name",
    "adi",
    "ad",
    "vergi dairesi adı",
  ]);
  const iCity = pickIndex(headers, ["il", "şehir", "city", "province", "il adı"]);
  const iDistrict = pickIndex(headers, ["ilçe", "ilce", "district", "ilçe adı"]);
  const iCode = pickIndex(headers, [
    "kod",
    "code",
    "muhbir_kodu",
    "muhasebe kodu",
    "muh bir kodu",
    "vd kodu",
  ]);
  if (iName < 0 || iCity < 0) {
    throw new Error(`CSV başlıkları uygun değil: ${headers.join(" | ")}`);
  }
  const out: Office[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const cells = matrix[r];
    const name = String(cells[iName] || "").trim();
    const city = String(cells[iCity] || "").trim();
    const district =
      (iDistrict >= 0 ? String(cells[iDistrict] || "").trim() : "") || "Merkez";
    const code = (iCode >= 0 ? String(cells[iCode] || "") : "").replace(/\D/g, "");
    if (!name || !city) continue;
    if (!code || code === "0") continue;
    out.push({
      name,
      code,
      city: titleTr(city),
      district: titleTr(district),
    });
  }
  return out;
}

async function loadOffices(fileArg: string | undefined): Promise<Office[]> {
  if (!fileArg) {
    console.log(`Kaynak: ${DEFAULT_JSON_URL}`);
    const res = await fetch(DEFAULT_JSON_URL);
    if (!res.ok) throw new Error(`JSON indirilemedi: HTTP ${res.status}`);
    return fromGithubJson(await res.json());
  }
  console.log(`Dosya: ${fileArg}`);
  const text = readFileSync(fileArg, "utf8");
  if (/\.json$/i.test(fileArg)) return fromGithubJson(JSON.parse(text));
  return fromCsv(text);
}

const clear = process.argv.includes("--clear");
const fileArg = process.argv.find(
  (a, i) => i >= 2 && !a.startsWith("-") && !a.includes("import-tax-offices"),
);

const offices = await loadOffices(fileArg);
console.log(`Okunan kayıt: ${offices.length}`);

const category = await ensureTahsilatResource("tax-offices");
const schema = await getSchema(category.id);
const tableName =
  (schema.category as { tableName?: string }).tableName || category.table_name;
if (!tableName) throw new Error("Vergi daireleri tablosu yok");

const col = (logical: string) => {
  const key = trKey(logical).replace(/[^a-z0-9]/g, "");
  const hit = schema.columns.find(
    (c) => trKey(c.name).replace(/[^a-z0-9]/g, "") === key,
  );
  if (!hit) throw new Error(`Sütun yok: ${logical}`);
  return hit.sqlName || hit.name;
};

const nameSql = col("name");
const codeSql = col("code");
const citySql = col("city");
const districtSql = col("district");
const provinceSql = col("province");

if (clear) {
  console.log("--clear: vergi daireleri siliniyor…");
  await pool.query(`DELETE FROM ${identifier(tableName)}`);
}

const [existing] = await pool.query<any[]>(
  `SELECT ${identifier(nameSql)} AS name, ${identifier(codeSql)} AS code
   FROM ${identifier(tableName)}`,
);
const seen = new Set<string>();
for (const row of existing) {
  const code = String(row.code || "").trim();
  const name = trKey(String(row.name || ""));
  if (code) seen.add(`c:${code}`);
  if (name) seen.add(`n:${name}`);
}

const prepared: Array<Array<string | number | null>> = [];
for (const o of offices) {
  const codeKey = o.code ? `c:${o.code}` : "";
  const nameKey = `n:${trKey(o.name)}`;
  if ((codeKey && seen.has(codeKey)) || seen.has(nameKey)) continue;
  if (codeKey) seen.add(codeKey);
  seen.add(nameKey);
  prepared.push([o.name, o.code || null, o.city, o.district, o.city]);
}

const sqlCols = [nameSql, codeSql, citySql, districtSql, provinceSql];
const names = ["active", ...sqlCols].map(identifier).join(",");
const one = `(${["?", ...sqlCols.map(() => "?")].join(",")})`;
const CHUNK = 300;
let done = 0;
for (let i = 0; i < prepared.length; i += CHUNK) {
  const part = prepared.slice(i, i + CHUNK);
  await pool.query(
    `INSERT INTO ${identifier(tableName)} (${names}) VALUES ${part.map(() => one).join(",")}`,
    part.flatMap((values) => [1, ...values]),
  );
  done += part.length;
  console.log(`  eklendi: ${done}/${prepared.length}`);
}

const [countRows] = await pool.query<any[]>(
  `SELECT COUNT(*) AS c FROM ${identifier(tableName)}`,
);
console.log(`Özet: yeni ${prepared.length} · tabloda toplam ${Number(countRows[0]?.c || 0)}`);
console.log("Bitti.");
await pool.end();
