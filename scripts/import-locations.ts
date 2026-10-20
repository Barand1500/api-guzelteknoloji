/**
 * Türkiye lokasyon CSV → MySQL (countries / provinces / districts / neighborhoods)
 *
 * Bizim yapı: Ülke · Şehir · İlçe · Mahalle · Posta Kodu
 * Excel’deki fazla sütunlar yok sayılır. Plaka yok.
 *
 * Kullanım (API sunucusunda, .env yanında):
 *   npm run db:import-locations -- /yol/turkiye_ulke_il_ilce_mahalle_posta_kodu.csv
 *
 * İsteğe bağlı:
 *   --clear   Mahalleleri silip yeniden yükler (ülke/şehir/ilçe durur)
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { getSchema } from "../src/backend/categories.js";
import { identifier, pool } from "../src/backend/database.js";
import { ensureTahsilatResource, type TahsilatResource } from "../src/backend/tahsilatCatalog.js";

function trKey(value: string) {
  return value
    .trim()
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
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

async function tableMeta(resource: TahsilatResource) {
  const category = await ensureTahsilatResource(resource);
  const schema = await getSchema(category.id);
  const tableName =
    (schema.category as { tableName?: string }).tableName || category.table_name;
  if (!tableName) throw new Error(`${resource}: tablo adı yok`);
  const cols = schema.columns.map((c) => ({
    key: trKey(c.name).replace(/[^a-z0-9]/g, ""),
    name: c.name,
    sqlName: c.sqlName || c.name,
  }));
  return { tableName, cols, schema };
}

function colSql(meta: Awaited<ReturnType<typeof tableMeta>>, logical: string) {
  const key = trKey(logical).replace(/[^a-z0-9]/g, "");
  const hit = meta.cols.find((c) => c.key === key);
  if (!hit) throw new Error(`Sütun yok: ${logical}`);
  return hit.sqlName;
}

async function bulkInsert(
  tableName: string,
  sqlCols: string[],
  rows: Array<Array<string | number | null>>,
  label: string,
) {
  if (!rows.length) {
    console.log(`  ${label}: 0 yeni`);
    return;
  }
  const names = ["active", ...sqlCols].map(identifier).join(",");
  const one = `(${["?", ...sqlCols.map(() => "?")].join(",")})`;
  const CHUNK = 400;
  let done = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const part = rows.slice(i, i + CHUNK);
    await pool.query(
      `INSERT INTO ${identifier(tableName)} (${names}) VALUES ${part.map(() => one).join(",")}`,
      part.flatMap((values) => [1, ...values]),
    );
    done += part.length;
    if (done % 2000 === 0 || done === rows.length) {
      console.log(`  ${label}: ${done}/${rows.length}`);
    }
  }
}

async function countRows(tableName: string) {
  const [rows] = await pool.query<any[]>(`SELECT COUNT(*) AS c FROM ${identifier(tableName)}`);
  return Number(rows[0]?.c || 0);
}

const fileArg = process.argv.find((a) => !a.startsWith("-") && a.endsWith(".csv"))
  || process.argv.find((a, i) => i >= 2 && !a.startsWith("-") && !a.includes("import-locations"));
const clear = process.argv.includes("--clear");

if (!fileArg) {
  throw new Error(
    "CSV yolu verin:\n  npm run db:import-locations -- /yol/turkiye_ulke_il_ilce_mahalle_posta_kodu.csv",
  );
}

console.log(`Dosya: ${fileArg}`);
const raw = readFileSync(fileArg, "utf8").replace(/^\uFEFF/, "");
const firstLine = raw.split(/\r?\n/, 1)[0] || "";
const delimiter = detectDelimiter(firstLine);
const matrix = parseDelimited(raw, delimiter);
if (matrix.length < 2) throw new Error("CSV boş veya sadece başlık");

const headers = matrix[0].map((h) => String(h || "").trim());
const iCountry = pickIndex(headers, ["ülke", "ulke", "country", "ülke adı"]);
const iCity = pickIndex(headers, ["şehir", "sehir", "il", "il adı", "şehir adı", "city", "province"]);
const iDistrict = pickIndex(headers, ["ilçe", "ilce", "ilçe adı", "district"]);
const iNeighborhood = pickIndex(headers, ["mahalle", "mahalle adı", "neighborhood"]);
const iPostal = pickIndex(headers, [
  "posta kodu",
  "postakodu",
  "posta_kodu",
  "pk",
  "zip",
  "postalcode",
  "postal code",
]);

if (iCity < 0) {
  throw new Error(`Şehir/İl sütunu bulunamadı. Başlıklar: ${headers.join(" | ")}`);
}

console.log(
  `Ayırıcı=${delimiter} · ülke=${iCountry} şehir=${iCity} ilçe=${iDistrict} mahalle=${iNeighborhood} posta=${iPostal}`,
);

type Line = {
  country: string;
  city: string;
  district: string;
  neighborhood: string;
  postalCode: string;
};

const lines: Line[] = [];
for (let r = 1; r < matrix.length; r++) {
  const cells = matrix[r];
  const city = String(cells[iCity] || "").trim();
  if (!city) continue;
  lines.push({
    country: (iCountry >= 0 ? String(cells[iCountry] || "") : "").trim() || "Türkiye",
    city,
    district: iDistrict >= 0 ? String(cells[iDistrict] || "").trim() : "",
    neighborhood: iNeighborhood >= 0 ? String(cells[iNeighborhood] || "").trim() : "",
    postalCode: iPostal >= 0 ? String(cells[iPostal] || "").replace(/\D/g, "").slice(0, 10) : "",
  });
}

console.log(`CSV satır: ${lines.length}`);

const countriesMeta = await tableMeta("countries");
const provincesMeta = await tableMeta("provinces");
const districtsMeta = await tableMeta("districts");
const neighborhoodsMeta = await tableMeta("neighborhoods");

if (clear) {
  console.log("--clear: mahalleler siliniyor…");
  await pool.query(`DELETE FROM ${identifier(neighborhoodsMeta.tableName)}`);
}

// --- Ülkeler ---
const countryNameSql = colSql(countriesMeta, "name");
const [countryRows] = await pool.query<any[]>(
  `SELECT id, ${identifier(countryNameSql)} AS name FROM ${identifier(countriesMeta.tableName)}`,
);
const countryIdByName = new Map<string, number>();
for (const row of countryRows) countryIdByName.set(trKey(String(row.name || "")), Number(row.id));

const newCountries = new Map<string, string>();
for (const line of lines) {
  const key = trKey(line.country);
  if (!countryIdByName.has(key) && !newCountries.has(key)) newCountries.set(key, line.country);
}
await bulkInsert(
  countriesMeta.tableName,
  [countryNameSql],
  [...newCountries.values()].map((name) => [name]),
  "ülke",
);
{
  const [fresh] = await pool.query<any[]>(
    `SELECT id, ${identifier(countryNameSql)} AS name FROM ${identifier(countriesMeta.tableName)}`,
  );
  countryIdByName.clear();
  for (const row of fresh) countryIdByName.set(trKey(String(row.name || "")), Number(row.id));
}

// --- Şehirler ---
const cityNameSql = colSql(provincesMeta, "name");
const cityCountrySql = colSql(provincesMeta, "country");
const cityCountryIdSql = colSql(provincesMeta, "countryId");
const [cityRows] = await pool.query<any[]>(
  `SELECT id, ${identifier(cityNameSql)} AS name FROM ${identifier(provincesMeta.tableName)}`,
);
const cityIdByName = new Map<string, number>();
for (const row of cityRows) cityIdByName.set(trKey(String(row.name || "")), Number(row.id));

const newCities = new Map<string, { name: string; country: string; countryId: number }>();
for (const line of lines) {
  const key = trKey(line.city);
  if (cityIdByName.has(key) || newCities.has(key)) continue;
  const countryId = countryIdByName.get(trKey(line.country)) || 0;
  newCities.set(key, { name: line.city, country: line.country, countryId });
}
await bulkInsert(
  provincesMeta.tableName,
  [cityNameSql, cityCountrySql, cityCountryIdSql],
  [...newCities.values()].map((c) => [c.name, c.country, c.countryId || null]),
  "şehir",
);
{
  const [fresh] = await pool.query<any[]>(
    `SELECT id, ${identifier(cityNameSql)} AS name FROM ${identifier(provincesMeta.tableName)}`,
  );
  cityIdByName.clear();
  for (const row of fresh) cityIdByName.set(trKey(String(row.name || "")), Number(row.id));
}

// --- İlçeler ---
const distNameSql = colSql(districtsMeta, "name");
const distProvSql = colSql(districtsMeta, "province");
const distProvIdSql = colSql(districtsMeta, "provinceId");
const [distRows] = await pool.query<any[]>(
  `SELECT id, ${identifier(distNameSql)} AS name, ${identifier(distProvSql)} AS province
   FROM ${identifier(districtsMeta.tableName)}`,
);
const districtIdByKey = new Map<string, number>();
for (const row of distRows) {
  districtIdByKey.set(`${trKey(String(row.province || ""))}|${trKey(String(row.name || ""))}`, Number(row.id));
}

const newDistricts = new Map<string, { name: string; province: string; provinceId: number }>();
for (const line of lines) {
  if (!line.district) continue;
  const key = `${trKey(line.city)}|${trKey(line.district)}`;
  if (districtIdByKey.has(key) || newDistricts.has(key)) continue;
  const provinceId = cityIdByName.get(trKey(line.city)) || 0;
  if (!provinceId) continue;
  newDistricts.set(key, { name: line.district, province: line.city, provinceId });
}
await bulkInsert(
  districtsMeta.tableName,
  [distNameSql, distProvSql, distProvIdSql],
  [...newDistricts.values()].map((d) => [d.name, d.province, d.provinceId]),
  "ilçe",
);
{
  const [fresh] = await pool.query<any[]>(
    `SELECT id, ${identifier(distNameSql)} AS name, ${identifier(distProvSql)} AS province
     FROM ${identifier(districtsMeta.tableName)}`,
  );
  districtIdByKey.clear();
  for (const row of fresh) {
    districtIdByKey.set(
      `${trKey(String(row.province || ""))}|${trKey(String(row.name || ""))}`,
      Number(row.id),
    );
  }
}

// --- Mahalleler ---
const nNameSql = colSql(neighborhoodsMeta, "name");
const nDistSql = colSql(neighborhoodsMeta, "district");
const nDistIdSql = colSql(neighborhoodsMeta, "districtId");
const nProvSql = colSql(neighborhoodsMeta, "province");
const nProvIdSql = colSql(neighborhoodsMeta, "provinceId");
const nPostalSql = colSql(neighborhoodsMeta, "postalCode");

const [nRows] = await pool.query<any[]>(
  `SELECT ${identifier(nNameSql)} AS name, ${identifier(nDistSql)} AS district, ${identifier(nProvSql)} AS province
   FROM ${identifier(neighborhoodsMeta.tableName)}`,
);
const neighborhoodSeen = new Set<string>();
for (const row of nRows) {
  neighborhoodSeen.add(
    `${trKey(String(row.province || ""))}|${trKey(String(row.district || ""))}|${trKey(String(row.name || ""))}`,
  );
}

const newNeighborhoods: Array<Array<string | number | null>> = [];
for (const line of lines) {
  if (!line.district || !line.neighborhood) continue;
  const key = `${trKey(line.city)}|${trKey(line.district)}|${trKey(line.neighborhood)}`;
  if (neighborhoodSeen.has(key)) continue;
  neighborhoodSeen.add(key);
  const provinceId = cityIdByName.get(trKey(line.city)) || 0;
  const districtId = districtIdByKey.get(`${trKey(line.city)}|${trKey(line.district)}`) || 0;
  if (!provinceId || !districtId) continue;
  newNeighborhoods.push([
    line.neighborhood,
    line.district,
    districtId,
    line.city,
    provinceId,
    line.postalCode || null,
  ]);
}

await bulkInsert(
  neighborhoodsMeta.tableName,
  [nNameSql, nDistSql, nDistIdSql, nProvSql, nProvIdSql, nPostalSql],
  newNeighborhoods,
  "mahalle",
);

console.log("Özet:");
console.log(`  ülke     : ${await countRows(countriesMeta.tableName)}`);
console.log(`  şehir    : ${await countRows(provincesMeta.tableName)}`);
console.log(`  ilçe     : ${await countRows(districtsMeta.tableName)}`);
console.log(`  mahalle  : ${await countRows(neighborhoodsMeta.tableName)}`);
console.log("Bitti.");
await pool.end();
