/**
 * Mevcut Tahsilat kayıtlarını otomatik bağlar (tek seferlik / idempotent):
 * - Bankalar.code ← BIN.bankCode (ada göre)
 * - BIN.bankCode / Sanal POS.bankCode ← Bankalar.code
 * - Vergi Daireleri city/district ← Lokasyonlar (il / ilçe adı)
 */
import { getCategoryColumns } from "./categories.js";
import { invalidateBinCache } from "./binsBootstrap.js";
import { columnName, identifier, pool } from "./database.js";
import { ensureTahsilatResource, type TahsilatResource } from "./tahsilatCatalog.js";

export type LinkBackfillStats = {
  banksCoded: number;
  binsLinked: number;
  virtualPosLinked: number;
  taxOfficesLinked: number;
  /** Banka URL’lerinden Sanal Pos’a kopyalanan kayıt */
  vposUrlsFilled: number;
};

/** camelCase / Türkçe alan adını güvenli SQL tanımlayıcısına çevir */
function sqlId(raw: string): string {
  const v = String(raw || "").trim();
  if (/^[a-z][a-z0-9_]{0,63}$/.test(v)) return identifier(v);
  return identifier(columnName(0, v));
}

function columnKey(name: string) {
  return name
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Eşleştirme anahtarı: ünvan / A.Ş. gürültüsünü azalt */
function matchKey(value: string) {
  return value
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(a\.?\s*s\.?|anonim|sirketi|şirketi|bankasi|bankası|t\.?)\b/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

async function tableMeta(resource: TahsilatResource) {
  const category = await ensureTahsilatResource(resource);
  const schema = await getCategoryColumns(category.id);
  const tableName =
    (schema.category as { tableName?: string }).tableName || category.table_name;
  if (!tableName) return null;
  const colSql = (name: string) => {
    const col = schema.columns.find((c) => columnKey(c.name) === columnKey(name));
    return col ? col.sqlName || col.name : null;
  };
  return { tableName, colSql };
}

type LoadedRow = { id: number; fields: Record<string, string> };

async function loadRows(resource: TahsilatResource, fields: string[]): Promise<LoadedRow[]> {
  const meta = await tableMeta(resource);
  if (!meta) return [];
  const cols = fields.map((f) => ({ key: f, sql: meta.colSql(f) })).filter((c) => c.sql);
  if (!cols.length) return [];
  // AS f0/f1… — camelCase (bankCode) identifier() regex’ini kırıyordu
  const select = [
    "id",
    ...cols.map((c, i) => `${sqlId(c.sql!)} AS ${identifier(`f${i}`)}`),
  ];
  const [rows] = await pool.query<any[]>(
    `SELECT ${select.join(",")} FROM ${sqlId(meta.tableName)}`,
  );
  return (rows || []).map((r) => {
    const fieldsMap: Record<string, string> = {};
    cols.forEach((c, i) => {
      fieldsMap[c.key] = String(r[`f${i}`] ?? "").trim();
    });
    return { id: Number(r.id), fields: fieldsMap };
  });
}

function pickDominantCode(codes: string[]): string {
  const counts = new Map<string, number>();
  for (const c of codes) {
    if (!c) continue;
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  let best = "";
  let bestN = 0;
  for (const [code, n] of counts) {
    if (n > bestN) {
      best = code;
      bestN = n;
    }
  }
  return best;
}

function findBestName(
  needle: string,
  haystack: string[],
): string | null {
  const key = matchKey(needle);
  if (!key) return null;
  const exact = haystack.find((h) => matchKey(h) === key);
  if (exact) return exact;
  // kısmi: "garanti" ↔ "t garanti bankasi a s"
  const partial = haystack.find((h) => {
    const hk = matchKey(h);
    return hk.includes(key) || key.includes(hk);
  });
  return partial || null;
}

/** Boş banka kodlarını BIN’den doldur; BIN/POS/vergi dairelerini bağla */
export async function backfillTahsilatLinks(): Promise<LinkBackfillStats> {
  const stats: LinkBackfillStats = {
    banksCoded: 0,
    binsLinked: 0,
    virtualPosLinked: 0,
    taxOfficesLinked: 0,
    vposUrlsFilled: 0,
  };

  const banksMeta = await tableMeta("banks");
  const binsMeta = await tableMeta("bins");
  const vposMeta = await tableMeta("virtual-pos");
  if (!banksMeta?.colSql("name") || !banksMeta.colSql("code")) {
    return stats;
  }

  const banks = await loadRows("banks", ["name", "code"]);
  const bins = binsMeta?.colSql("bank")
    ? await loadRows("bins", ["bank", "bankCode"])
    : [];

  // 1) Bankalar.code boşsa → aynı adlı BIN’lerde en sık bankCode
  const codeByBankName = new Map<string, string[]>();
  for (const b of bins) {
    const bank = b.fields.bank;
    const bankCode = b.fields.bankCode;
    if (!bank || !bankCode) continue;
    const list = codeByBankName.get(bank) || [];
    list.push(bankCode);
    codeByBankName.set(bank, list);
  }

  const bankCodeCol = banksMeta.colSql("code")!;
  for (const bank of banks) {
    if (bank.fields.code) continue;
    const bankName = bank.fields.name;
    let codes = codeByBankName.get(bankName) || [];
    if (!codes.length) {
      for (const [binBank, list] of codeByBankName) {
        if (matchKey(binBank) === matchKey(bankName) || findBestName(binBank, [bankName])) {
          codes = [...codes, ...list];
        }
      }
    }
    const code = pickDominantCode(codes);
    if (!code) continue;
    await pool.query(
      `UPDATE ${sqlId(banksMeta.tableName)} SET ${sqlId(bankCodeCol)}=? WHERE id=? AND (${sqlId(bankCodeCol)} IS NULL OR TRIM(${sqlId(bankCodeCol)})='')`,
      [code, bank.id],
    );
    bank.fields.code = code;
    stats.banksCoded += 1;
  }

  const banksFresh = await loadRows("banks", ["name", "code"]);
  const bankByKey = new Map<string, { name: string; code: string }>();
  for (const b of banksFresh) {
    if (!b.fields.code) continue;
    bankByKey.set(matchKey(b.fields.name), { name: b.fields.name, code: b.fields.code });
  }

  // 2) BIN.bankCode boşsa bankadan doldur
  if (binsMeta?.colSql("bank") && binsMeta.colSql("bankCode")) {
    const nameCol = binsMeta.colSql("bank")!;
    const codeCol = binsMeta.colSql("bankCode")!;
    const binsNow = await loadRows("bins", ["bank", "bankCode"]);
    for (const row of binsNow) {
      if (row.fields.bankCode) continue;
      if (!row.fields.bank) continue;
      const key = matchKey(row.fields.bank);
      const hit =
        bankByKey.get(key) ||
        [...bankByKey.entries()].find(([k]) => k.includes(key) || key.includes(k))?.[1];
      if (!hit) continue;
      await pool.query(
        `UPDATE ${sqlId(binsMeta.tableName)}
         SET ${sqlId(codeCol)}=?, ${sqlId(nameCol)}=?
         WHERE id=?`,
        [hit.code, hit.name, row.id],
      );
      stats.binsLinked += 1;
    }
    if (stats.binsLinked) invalidateBinCache();
  }

  // 3) Sanal POS.bankCode
  if (vposMeta?.colSql("bank") && vposMeta.colSql("bankCode")) {
    const nameCol = vposMeta.colSql("bank")!;
    const codeCol = vposMeta.colSql("bankCode")!;
    const rows = await loadRows("virtual-pos", ["bank", "bankCode"]);
    for (const row of rows) {
      if (row.fields.bankCode) continue;
      if (!row.fields.bank) continue;
      const key = matchKey(row.fields.bank);
      const hit =
        bankByKey.get(key) ||
        [...bankByKey.entries()].find(([k]) => k.includes(key) || key.includes(k))?.[1];
      if (!hit) continue;
      await pool.query(
        `UPDATE ${sqlId(vposMeta.tableName)}
         SET ${sqlId(codeCol)}=?, ${sqlId(nameCol)}=?
         WHERE id=?`,
        [hit.code, hit.name, row.id],
      );
      stats.virtualPosLinked += 1;
    }
  }

  // 4) Vergi daireleri → Lokasyonlar
  const taxMeta = await tableMeta("tax-offices");
  const provinces = await loadRows("provinces", ["name"]);
  const districts = await loadRows("districts", ["name", "province"]);
  if (taxMeta && provinces.length) {
    const cityCol = taxMeta.colSql("city");
    const districtCol = taxMeta.colSql("district");
    const provinceCol = taxMeta.colSql("province");
    const taxRows = await loadRows("tax-offices", ["city", "district", "province", "name"]);
    const provinceNames = provinces.map((p) => p.fields.name).filter(Boolean);

    for (const tax of taxRows) {
      const rawCity = tax.fields.city || tax.fields.province;
      const rawDistrict = tax.fields.district;
      if (!rawCity && !rawDistrict) continue;

      const cityHit = rawCity ? findBestName(rawCity, provinceNames) : null;
      let districtHit: string | null = null;
      if (rawDistrict && (cityHit || rawCity)) {
        const cityForDistrict = cityHit || rawCity;
        const districtPool = districts
          .filter(
            (d) =>
              matchKey(d.fields.province) === matchKey(cityForDistrict) ||
              Boolean(findBestName(d.fields.province, [cityForDistrict])),
          )
          .map((d) => d.fields.name);
        districtHit = findBestName(rawDistrict, districtPool);
      }

      if (!cityHit && !districtHit) continue;

      const sets: string[] = [];
      const vals: unknown[] = [];
      if (cityCol && cityHit && cityHit !== tax.fields.city) {
        sets.push(`${sqlId(cityCol)}=?`);
        vals.push(cityHit);
      }
      if (provinceCol && cityHit && cityHit !== tax.fields.province) {
        sets.push(`${sqlId(provinceCol)}=?`);
        vals.push(cityHit);
      }
      if (districtCol && districtHit && districtHit !== tax.fields.district) {
        sets.push(`${sqlId(districtCol)}=?`);
        vals.push(districtHit);
      }
      if (!sets.length) continue;
      vals.push(tax.id);
      await pool.query(
        `UPDATE ${sqlId(taxMeta.tableName)} SET ${sets.join(",")} WHERE id=?`,
        vals,
      );
      stats.taxOfficesLinked += 1;
    }
  }

  // 5) Bankalar’daki 3DS/API/XML/güvenlik → boş Sanal Pos alanlarına kopyala (taşınma)
  if (vposMeta && banksMeta) {
    const banksFull = await loadRows("banks", [
      "name",
      "code",
      "gateway3dsUrl",
      "apiUrl",
      "xmlUrl",
      "securityTypes",
    ]);
    const vposRows = await loadRows("virtual-pos", [
      "bank",
      "bankCode",
      "gateway3dsUrl",
      "apiUrl",
      "xmlUrl",
      "securityTypes",
    ]);
    const bankByCode = new Map<string, (typeof banksFull)[0]>();
    const bankByName = new Map<string, (typeof banksFull)[0]>();
    for (const b of banksFull) {
      if (b.fields.code) bankByCode.set(b.fields.code, b);
      if (b.fields.name) bankByName.set(matchKey(b.fields.name), b);
    }
    for (const row of vposRows) {
      const needs =
        !row.fields.gateway3dsUrl ||
        !row.fields.apiUrl ||
        !row.fields.xmlUrl ||
        !row.fields.securityTypes;
      if (!needs) continue;
      const bank =
        (row.fields.bankCode && bankByCode.get(row.fields.bankCode)) ||
        (row.fields.bank ? bankByName.get(matchKey(row.fields.bank)) : undefined) ||
        [...bankByName.entries()].find(
          ([k]) =>
            row.fields.bank &&
            (k.includes(matchKey(row.fields.bank)) || matchKey(row.fields.bank).includes(k)),
        )?.[1];
      if (!bank) continue;
      const sets: string[] = [];
      const vals: unknown[] = [];
      const copy = (field: string, col: string | null) => {
        if (!col) return;
        if (row.fields[field]) return;
        const src = bank.fields[field];
        if (!src) return;
        sets.push(`${sqlId(col)}=?`);
        vals.push(src);
      };
      copy("gateway3dsUrl", vposMeta.colSql("gateway3dsUrl"));
      copy("apiUrl", vposMeta.colSql("apiUrl"));
      copy("xmlUrl", vposMeta.colSql("xmlUrl"));
      copy("securityTypes", vposMeta.colSql("securityTypes"));
      if (!sets.length) continue;
      vals.push(row.id);
      await pool.query(
        `UPDATE ${sqlId(vposMeta.tableName)} SET ${sets.join(",")} WHERE id=?`,
        vals,
      );
      stats.vposUrlsFilled += 1;
    }
  }

  console.info(
    `[tahsilat-link] banksCoded=${stats.banksCoded} binsLinked=${stats.binsLinked} vposLinked=${stats.virtualPosLinked} taxLinked=${stats.taxOfficesLinked} vposUrls=${stats.vposUrlsFilled}`,
  );
  return stats;
}

let lastRunAt = 0;
const COOLDOWN_MS = 60_000;

/** Katalog açılışında / admin listesinde: en fazla dakikada bir */
export async function maybeBackfillTahsilatLinks(): Promise<LinkBackfillStats | null> {
  const now = Date.now();
  if (now - lastRunAt < COOLDOWN_MS) return null;
  lastRunAt = now;
  try {
    return await backfillTahsilatLinks();
  } catch (err) {
    console.warn("[tahsilat-link] backfill atlandı:", err);
    return null;
  }
}
