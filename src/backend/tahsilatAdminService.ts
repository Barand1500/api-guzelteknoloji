/**
 * Tahsilat panel → MySQL.
 * Satır ekle / güncelle / sil — tam liste replace riskli olduğu için tekil CRUD.
 */
import { randomUUID } from "crypto";
import { getSchema, getSchemaPage, InputError } from "./categories.js";
import { invalidateBinCache } from "./binsBootstrap.js";
import { identifier, pool } from "./database.js";
import {
  ensureTahsilatFolderId,
  ensureTahsilatResource,
  isTahsilatResource,
  type TahsilatResource,
} from "./tahsilatCatalog.js";

export type TahsilatAdminRow = {
  id: string;
  active: boolean;
  data: Record<string, string | number | boolean | null>;
};

async function recordTahsilatChange(
  resource: string,
  action: "create" | "update" | "delete",
  rowId: string,
  summary: string,
) {
  try {
    await pool.query(
      `INSERT INTO api_tahsilat_change_log (resource, action, row_id, summary) VALUES (?,?,?,?)`,
      [resource, action, String(rowId || ""), String(summary || "").slice(0, 512)],
    );
  } catch (err) {
    console.warn("[tahsilat] change log yazılamadı:", err);
  }
}

function summarizeRow(
  resource: string,
  action: string,
  rowId: string,
  data?: Record<string, unknown> | null,
) {
  const pick = (...keys: string[]) => {
    if (!data) return "";
    for (const key of keys) {
      const hit = Object.entries(data).find(
        ([name]) => columnKey(name) === columnKey(key),
      );
      if (hit?.[1] != null && String(hit[1]).trim()) return String(hit[1]).trim();
    }
    return "";
  };
  const label =
    pick("name", "adi", "bin", "code", "shortName") ||
    (rowId ? `#${rowId}` : "");
  const verb =
    action === "create" ? "eklendi" : action === "delete" ? "silindi" : "güncellendi";
  return `${resource}: ${label} ${verb}`.slice(0, 512);
}

export async function listTahsilatChangeLog(limit = 100) {
  const safe = Math.min(500, Math.max(1, Number(limit) || 100));
  const [rows] = await pool.query<any[]>(
    `SELECT id, resource, action, row_id AS rowId, summary, created_at AS createdAt
     FROM api_tahsilat_change_log
     ORDER BY id DESC
     LIMIT ?`,
    [safe],
  );
  return (rows || []).map((r) => ({
    id: String(r.id),
    resource: String(r.resource || ""),
    action: String(r.action || ""),
    rowId: String(r.rowId || ""),
    summary: String(r.summary || ""),
    createdAt:
      r.createdAt instanceof Date
        ? r.createdAt.toISOString()
        : String(r.createdAt || ""),
  }));
}

function columnKey(name: string) {
  return name
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function toSqlValue(value: unknown, fieldType: string): string | number | null {
  if (value === "" || value === undefined || value === null) return null;
  if (fieldType === "integer") {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }
  return String(value);
}

export async function adminListTahsilat(
  resource: string,
  page?: { limit?: number; offset?: number },
) {
  if (!isTahsilatResource(resource)) {
    throw new InputError("Bilinmeyen Tahsilat kaynağı", 404);
  }
  // Bağ doldurma listeyi bekletmesin — arkada, en fazla dakikada bir
  if (
    resource === "banks" ||
    resource === "bins" ||
    resource === "virtual-pos" ||
    resource === "tax-offices"
  ) {
    const { maybeBackfillTahsilatLinks } = await import("./tahsilatLinkBackfill.js");
    void maybeBackfillTahsilatLinks();
  }
  const category = await ensureTahsilatResource(resource);
  const limit = page?.limit;
  const offset = page?.offset ?? 0;
  if (limit != null && Number.isFinite(limit) && limit > 0) {
    const schema = await getSchemaPage(category.id, limit, offset);
    const rows: TahsilatAdminRow[] = schema.rows.map((row) => {
      const data: Record<string, string | number | boolean | null> = {};
      for (const col of schema.columns) {
        const raw = row.data?.[String(col.id)];
        data[col.name] = raw === undefined || raw === null || raw === "" ? "" : raw;
      }
      return {
        id: String(row.id),
        active: row.active !== false,
        data,
      };
    });
    return {
      resource: resource as TahsilatResource,
      category: schema.category,
      columns: schema.columns.map((c) => ({
        id: c.id,
        name: c.name,
        fieldType: c.fieldType,
      })),
      rows,
      total: schema.total,
    };
  }
  const schema = await getSchema(category.id);
  const rows: TahsilatAdminRow[] = schema.rows.map((row) => {
    const data: Record<string, string | number | boolean | null> = {};
    for (const col of schema.columns) {
      const raw = row.data?.[String(col.id)];
      data[col.name] = raw === undefined || raw === null || raw === "" ? "" : raw;
    }
    return {
      id: String(row.id),
      active: row.active !== false,
      data,
    };
  });
  return {
    resource: resource as TahsilatResource,
    category: schema.category,
    columns: schema.columns.map((c) => ({
      id: c.id,
      name: c.name,
      fieldType: c.fieldType,
    })),
    rows,
    total: rows.length,
  };
}

function mapIncomingData(
  schema: Awaited<ReturnType<typeof getSchema>>,
  incoming: Record<string, unknown>,
) {
  const byName = new Map(schema.columns.map((c) => [columnKey(c.name), c]));
  const mapped: Array<{ sqlName: string; fieldType: string; value: unknown }> = [];
  for (const [key, value] of Object.entries(incoming)) {
    const col = byName.get(columnKey(key));
    if (!col) continue;
    const sqlName = col.sqlName || col.name;
    mapped.push({ sqlName, fieldType: col.fieldType, value });
  }
  return mapped;
}

function pickIncoming(data: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const hit = Object.entries(data).find(([name]) => columnKey(name) === columnKey(key));
    if (hit?.[1] != null && String(hit[1]).trim()) return String(hit[1]).trim();
  }
  return "";
}

async function resourceTableMeta(resource: TahsilatResource) {
  const category = await ensureTahsilatResource(resource);
  const schema = await getSchema(category.id);
  const tableName =
    (schema.category as { tableName?: string }).tableName || category.table_name;
  if (!tableName) return null;
  const colSql = (name: string) => {
    const col = schema.columns.find((c) => columnKey(c.name) === columnKey(name));
    return col ? col.sqlName || col.name : null;
  };
  return { tableName, colSql, schema };
}

async function readRowFields(
  tableName: string,
  id: number,
  sqlNames: string[],
): Promise<Record<string, string>> {
  const wanted = sqlNames.filter(Boolean);
  if (!wanted.length) return {};
  const [rows] = await pool.query<any[]>(
    `SELECT ${wanted.map(identifier).join(",")} FROM ${identifier(tableName)} WHERE id=? LIMIT 1`,
    [id],
  );
  const row = rows[0] || {};
  const out: Record<string, string> = {};
  for (const name of wanted) out[name] = String(row[name] ?? "").trim();
  return out;
}

/**
 * Banka code/ad değişince BIN + Sanal POS referanslarını güncelle (bağ kopmasın).
 * Eşleme: bankCode öncelikli; kod yoksa banka adı.
 */
async function cascadeBankIdentity(opts: {
  oldCode: string;
  newCode: string;
  oldName: string;
  newName: string;
}) {
  const { oldCode, newCode, oldName, newName } = opts;
  if (!newName && !newCode) return;
  if (oldCode === newCode && oldName === newName) return;

  const targets: Array<{ resource: TahsilatResource; codeField: string; nameField: string }> = [
    { resource: "bins", codeField: "bankCode", nameField: "bank" },
    { resource: "virtual-pos", codeField: "bankCode", nameField: "bank" },
  ];

  for (const target of targets) {
    const meta = await resourceTableMeta(target.resource);
    if (!meta) continue;
    const codeCol = meta.colSql(target.codeField);
    const nameCol = meta.colSql(target.nameField);
    if (!nameCol) continue;

    const sets: string[] = [];
    const values: unknown[] = [];
    if (nameCol && newName) {
      sets.push(`${identifier(nameCol)}=?`);
      values.push(newName);
    }
    if (codeCol && newCode) {
      sets.push(`${identifier(codeCol)}=?`);
      values.push(newCode);
    }
    if (!sets.length) continue;

    // Kod varsa kodla; yoksa adla eşle (eski kayıtlarda bankCode boş olabilir)
    const where: string[] = [];
    const whereVals: unknown[] = [];
    if (codeCol && oldCode) {
      where.push(`${identifier(codeCol)}=?`);
      whereVals.push(oldCode);
      if (oldName) {
        where.push(
          `(${identifier(codeCol)} IS NULL OR TRIM(${identifier(codeCol)})='') AND ${identifier(nameCol)}=?`,
        );
        whereVals.push(oldName);
      }
    } else if (oldName) {
      where.push(`${identifier(nameCol)}=?`);
      whereVals.push(oldName);
    }
    if (!where.length) continue;

    await pool.query(
      `UPDATE ${identifier(meta.tableName)} SET ${sets.join(",")} WHERE ${where.join(" OR ")}`,
      [...values, ...whereVals],
    );
    if (target.resource === "bins") invalidateBinCache();
  }
}

/** İl adı değişince vergi daireleri + ilçe/mahalle province alanları */
async function cascadeProvinceName(oldName: string, newName: string) {
  if (!oldName || !newName || oldName === newName) return;

  const tax = await resourceTableMeta("tax-offices");
  if (tax) {
    const cityCol = tax.colSql("city");
    const provinceCol = tax.colSql("province");
    if (cityCol) {
      await pool.query(
        `UPDATE ${identifier(tax.tableName)} SET ${identifier(cityCol)}=? WHERE ${identifier(cityCol)}=?`,
        [newName, oldName],
      );
    }
    if (provinceCol) {
      await pool.query(
        `UPDATE ${identifier(tax.tableName)} SET ${identifier(provinceCol)}=? WHERE ${identifier(provinceCol)}=?`,
        [newName, oldName],
      );
    }
  }

  for (const resource of ["districts", "neighborhoods"] as const) {
    const meta = await resourceTableMeta(resource);
    if (!meta) continue;
    const provinceCol = meta.colSql("province");
    if (!provinceCol) continue;
    await pool.query(
      `UPDATE ${identifier(meta.tableName)} SET ${identifier(provinceCol)}=? WHERE ${identifier(provinceCol)}=?`,
      [newName, oldName],
    );
  }
}

/** İlçe adı değişince vergi daireleri + mahalle district (aynı il içinde) */
async function cascadeDistrictName(opts: {
  oldDistrict: string;
  newDistrict: string;
  province: string;
}) {
  const { oldDistrict, newDistrict, province } = opts;
  if (!oldDistrict || !newDistrict || oldDistrict === newDistrict) return;

  const tax = await resourceTableMeta("tax-offices");
  if (tax) {
    const districtCol = tax.colSql("district");
    const cityCol = tax.colSql("city");
    const provinceCol = tax.colSql("province");
    if (districtCol) {
      if (cityCol && province) {
        await pool.query(
          `UPDATE ${identifier(tax.tableName)} SET ${identifier(districtCol)}=?
           WHERE ${identifier(districtCol)}=? AND (${identifier(cityCol)}=?${
             provinceCol ? ` OR ${identifier(provinceCol)}=?` : ""
           })`,
          provinceCol
            ? [newDistrict, oldDistrict, province, province]
            : [newDistrict, oldDistrict, province],
        );
      } else {
        await pool.query(
          `UPDATE ${identifier(tax.tableName)} SET ${identifier(districtCol)}=? WHERE ${identifier(districtCol)}=?`,
          [newDistrict, oldDistrict],
        );
      }
    }
  }

  const neigh = await resourceTableMeta("neighborhoods");
  if (neigh) {
    const districtCol = neigh.colSql("district");
    const provinceCol = neigh.colSql("province");
    if (districtCol) {
      if (provinceCol && province) {
        await pool.query(
          `UPDATE ${identifier(neigh.tableName)} SET ${identifier(districtCol)}=?
           WHERE ${identifier(districtCol)}=? AND ${identifier(provinceCol)}=?`,
          [newDistrict, oldDistrict, province],
        );
      } else {
        await pool.query(
          `UPDATE ${identifier(neigh.tableName)} SET ${identifier(districtCol)}=? WHERE ${identifier(districtCol)}=?`,
          [newDistrict, oldDistrict],
        );
      }
    }
  }
}

/** Tek satır ekle veya güncelle; banka/lokasyon değişiminde bağlı kayıtları günceller. */
export async function adminUpsertTahsilatRow(
  resource: string,
  input: {
    id?: string | number | null;
    active?: boolean;
    data?: Record<string, unknown>;
  },
) {
  if (!isTahsilatResource(resource)) {
    throw new InputError("Bilinmeyen Tahsilat kaynağı", 404);
  }
  if (!input || typeof input !== "object") throw new InputError("Satır gerekli");

  const category = await ensureTahsilatResource(resource);
  const schema = await getSchema(category.id);
  const tableName =
    (schema.category as { tableName?: string }).tableName || category.table_name;
  if (!tableName) throw new InputError("Tablo adı bulunamadı", 500);

  const incomingData = input.data && typeof input.data === "object" ? input.data : {};
  const fields = mapIncomingData(schema, incomingData);
  const active = input.active === false ? 0 : 1;
  const idRaw = input.id == null ? "" : String(input.id);
  const existingId = /^[1-9]\d*$/.test(idRaw) ? Number(idRaw) : null;
  let action: "create" | "update" = existingId ? "update" : "create";
  let rowId = existingId ? String(existingId) : "";

  let beforeBank: { code: string; name: string } | null = null;
  let beforeProvince: string | null = null;
  let beforeDistrict: { name: string; province: string } | null = null;

  if (existingId) {
    if (resource === "banks") {
      const codeCol = schema.columns.find((c) => columnKey(c.name) === "code");
      const nameCol = schema.columns.find((c) => columnKey(c.name) === "name");
      const sqls = [codeCol?.sqlName || codeCol?.name, nameCol?.sqlName || nameCol?.name].filter(
        Boolean,
      ) as string[];
      const raw = await readRowFields(tableName, existingId, sqls);
      beforeBank = {
        code: codeCol ? raw[codeCol.sqlName || codeCol.name] || "" : "",
        name: nameCol ? raw[nameCol.sqlName || nameCol.name] || "" : "",
      };
    }
    if (resource === "provinces") {
      const nameCol = schema.columns.find((c) => columnKey(c.name) === "name");
      if (nameCol) {
        const raw = await readRowFields(tableName, existingId, [nameCol.sqlName || nameCol.name]);
        beforeProvince = raw[nameCol.sqlName || nameCol.name] || "";
      }
    }
    if (resource === "districts") {
      const nameCol = schema.columns.find((c) => columnKey(c.name) === "name");
      const provinceCol = schema.columns.find((c) => columnKey(c.name) === "province");
      const sqls = [nameCol?.sqlName || nameCol?.name, provinceCol?.sqlName || provinceCol?.name].filter(
        Boolean,
      ) as string[];
      const raw = await readRowFields(tableName, existingId, sqls);
      beforeDistrict = {
        name: nameCol ? raw[nameCol.sqlName || nameCol.name] || "" : "",
        province: provinceCol ? raw[provinceCol.sqlName || provinceCol.name] || "" : "",
      };
    }

    const [found] = await pool.query<any[]>(
      `SELECT id FROM ${identifier(tableName)} WHERE id=? LIMIT 1`,
      [existingId],
    );
    if (!found[0]) throw new InputError("Kayıt bulunamadı", 404);
    if (fields.length) {
      const sets = ["active=?", ...fields.map((f) => `${identifier(f.sqlName)}=?`)];
      const values = [active, ...fields.map((f) => toSqlValue(f.value, f.fieldType)), existingId];
      await pool.query(
        `UPDATE ${identifier(tableName)} SET ${sets.join(",")} WHERE id=?`,
        values,
      );
    } else {
      await pool.query(`UPDATE ${identifier(tableName)} SET active=? WHERE id=?`, [active, existingId]);
    }
  } else {
    const names = ["active", ...fields.map((f) => f.sqlName)];
    const values = [active, ...fields.map((f) => toSqlValue(f.value, f.fieldType))];
    const [inserted] = await pool.query<any>(
      `INSERT INTO ${identifier(tableName)} (${names.map(identifier).join(",")}) VALUES (${names.map(() => "?").join(",")})`,
      values,
    );
    rowId = inserted?.insertId ? String(inserted.insertId) : "";
    action = "create";
    if (resource === "companies" && inserted?.insertId) {
      await issueCompanyApiKey(String(inserted.insertId), { forceNew: true });
    }
  }

  if (resource === "companies" && existingId) {
    await ensureCompanyApiKey(String(existingId));
  }

  if (resource === "banks" && beforeBank) {
    const newCode = pickIncoming(incomingData, "code") || beforeBank.code;
    const newName = pickIncoming(incomingData, "name") || beforeBank.name;
    await cascadeBankIdentity({
      oldCode: beforeBank.code,
      newCode,
      oldName: beforeBank.name,
      newName,
    });
  }
  if (resource === "provinces" && beforeProvince) {
    const newName = pickIncoming(incomingData, "name") || beforeProvince;
    await cascadeProvinceName(beforeProvince, newName);
  }
  if (resource === "districts" && beforeDistrict) {
    const newDistrict = pickIncoming(incomingData, "name") || beforeDistrict.name;
    const province =
      pickIncoming(incomingData, "province") || beforeDistrict.province;
    await cascadeDistrictName({
      oldDistrict: beforeDistrict.name,
      newDistrict,
      province,
    });
  }

  if (resource === "bins") invalidateBinCache();
  if (resource === "companies") invalidateCompanyAccessCache();
  await recordTahsilatChange(
    resource,
    action,
    rowId,
    summarizeRow(resource, action, rowId, incomingData as Record<string, unknown>),
  );

  return adminListTahsilat(resource);
}

async function companyTableMeta() {
  const category = await ensureTahsilatResource("companies");
  const schema = await getSchema(category.id);
  const tableName =
    (schema.category as { tableName?: string }).tableName || category.table_name;
  if (!tableName) throw new InputError("Firma tablosu bulunamadı", 500);
  const colByName = new Map(schema.columns.map((c) => [columnKey(c.name), c]));
  const apiKeyCol = colByName.get(columnKey("apiKey"));
  const apiKeyIdCol = colByName.get(columnKey("apiKeyId"));
  if (!apiKeyCol || !apiKeyIdCol) {
    throw new InputError("Firma API Key sütunları eksik — kataloğu yenileyin", 500);
  }
  return {
    tableName,
    apiKeySql: apiKeyCol.sqlName || apiKeyCol.name,
    apiKeyIdSql: apiKeyIdCol.sqlName || apiKeyIdCol.name,
    nameCol: colByName.get(columnKey("name")),
    domainCol: colByName.get(columnKey("domain")),
    columns: colByName,
  };
}

/**
 * Firma anahtarı engelli mi? (merkezi API'ye gelen her X-API-Key isteğinde kontrol edilir)
 * - Firma kaydı varsa: durdurulmuşsa (pasif) veya lisans süresi dolmuşsa engelli
 * - Firma kaydı yoksa ve anahtar bir firma anahtarıysa ("Tahsilat · …"): firma silinmiş sayılır, engelli
 * - Elle oluşturulmuş diğer anahtarlar etkilenmez
 * Sonuç 20 sn bellekte tutulur; firma kaydı değişince sıfırlanır.
 */
const COMPANY_BLOCK_TTL_MS = 20_000;
const companyBlockCache = new Map<string, { at: number; blocked: boolean }>();

export function invalidateCompanyAccessCache() {
  companyBlockCache.clear();
}

export async function companyKeyBlocked(keyId: string): Promise<boolean> {
  const hit = companyBlockCache.get(keyId);
  if (hit && Date.now() - hit.at < COMPANY_BLOCK_TTL_MS) return hit.blocked;
  let blocked = false;
  try {
    const meta = await companyTableMeta();
    const licenseCol = meta.columns.get(columnKey("licenseEndsAt"));
    const licenseSelect = licenseCol ? `, ${identifier(licenseCol.sqlName || licenseCol.name)} AS licenseEndsAt` : "";
    const [rows] = await pool.query<any[]>(
      `SELECT active${licenseSelect} FROM ${identifier(meta.tableName)} WHERE ${identifier(meta.apiKeyIdSql)}=? LIMIT 1`,
      [keyId],
    );
    if (rows[0]) {
      const license = rows[0].licenseEndsAt ? new Date(String(rows[0].licenseEndsAt)).getTime() : NaN;
      blocked = !rows[0].active || (Number.isFinite(license) && Date.now() > license);
    } else {
      const [keys] = await pool.query<any[]>("SELECT project_name FROM api_keys WHERE id=? LIMIT 1", [keyId]);
      blocked = String(keys[0]?.project_name || "").startsWith("Tahsilat · ");
    }
  } catch (error) {
    // Firma tablosu okunamazsa mevcut davranış korunur (veri akışı kesilmez); log'a yazılır
    console.warn("[company-access] kontrol yapılamadı:", error instanceof Error ? error.message : error);
    return false;
  }
  companyBlockCache.set(keyId, { at: Date.now(), blocked });
  return blocked;
}

/** Resolve a tenant database only from a previously authenticated company API key. */
export async function tenantDatabaseForApiKeyId(keyId: string) {
  if (!keyId || keyId.length > 64) throw new InputError("Firma anahtarı geçersiz", 401);
  const meta = await companyTableMeta();
  const col = (name: string) => {
    const hit = meta.columns.get(columnKey(name));
    if (!hit) throw new InputError(`Firma ${name} alanı eksik`, 503);
    return identifier(hit.sqlName || hit.name);
  };
  const [rows] = await pool.query<any[]>(
    `SELECT id, ${col("name")} AS companyName, ${col("domain")} AS domain,
      ${col("domainActive")} AS domainActive,
      ${col("dbHost")} AS dbHost, ${col("dbPort")} AS dbPort,
      ${col("dbName")} AS dbName, ${col("dbUser")} AS dbUser,
      ${col("dbPassword")} AS dbPassword, ${col("dbActive")} AS dbActive
     FROM ${identifier(meta.tableName)}
     WHERE ${identifier(meta.apiKeyIdSql)}=? AND active=1 LIMIT 2`,
    [keyId],
  );
  const row = rows[0];
  const enabled = [true, 1, "1", "true", "yes", "evet"].includes(
    typeof row?.dbActive === "string" ? row.dbActive.toLowerCase() : row?.dbActive,
  );
  const domainEnabled = [true, 1, "1", "true", "yes", "evet"].includes(
    typeof row?.domainActive === "string" ? row.domainActive.toLowerCase() : row?.domainActive,
  );
  if (rows.length !== 1 || !row || !enabled || !domainEnabled || !row.domain || !row.dbHost || !row.dbName || !row.dbUser || !row.dbPassword) {
    throw new InputError("Bu API anahtarı için aktif firma veritabanı bulunamadı", 403);
  }
  return {
    companyId: String(row.id),
    companyName: String(row.companyName || ""),
    domain: String(row.domain || ""),
    host: String(row.dbHost),
    port: Number(row.dbPort) || 3306,
    database: String(row.dbName),
    user: String(row.dbUser),
    password: String(row.dbPassword),
  };
}

/** Firma için Tahsilat klasörüne yetkili gtk_ anahtarı üret / yenile */
export async function issueCompanyApiKey(
  companyId: string,
  options: { forceNew?: boolean } = {},
) {
  if (!/^[1-9]\d*$/.test(companyId)) throw new InputError("Geçersiz firma id");
  const meta = await companyTableMeta();
  const [rows] = await pool.query<any[]>(
    `SELECT id, ${identifier(meta.apiKeySql)} AS apiKey, ${identifier(meta.apiKeyIdSql)} AS apiKeyId
     ${meta.nameCol ? `, ${identifier(meta.nameCol.sqlName || meta.nameCol.name)} AS companyName` : ""}
     ${meta.domainCol ? `, ${identifier(meta.domainCol.sqlName || meta.domainCol.name)} AS domain` : ""}
     FROM ${identifier(meta.tableName)} WHERE id=? LIMIT 1`,
    [Number(companyId)],
  );
  const row = rows[0];
  if (!row) throw new InputError("Firma bulunamadı", 404);

  const folderId = await ensureTahsilatFolderId();
  if (!folderId) throw new InputError("Tahsilat klasörü oluşturulamadı", 500);

  const projectName = String(row.companyName || row.domain || `Firma #${companyId}`).slice(0, 120);
  const existingKeyId = String(row.apiKeyId || "").trim();
  let keyId = existingKeyId;
  let apiKey = `gtk_${randomUUID().replace(/-/g, "")}`;

  if (existingKeyId && !options.forceNew) {
    const [keys] = await pool.query<any[]>(
      "SELECT id, api_key FROM api_keys WHERE id=? LIMIT 1",
      [existingKeyId],
    );
    if (keys[0]) {
      await pool.query(
        `UPDATE ${identifier(meta.tableName)} SET ${identifier(meta.apiKeySql)}=?, ${identifier(meta.apiKeyIdSql)}=? WHERE id=?`,
        [keys[0].api_key, keys[0].id, Number(companyId)],
      );
      return { apiKey: String(keys[0].api_key), apiKeyId: String(keys[0].id) };
    }
  }

  if (existingKeyId && options.forceNew) {
    await pool.query("UPDATE api_keys SET api_key=? WHERE id=?", [apiKey, existingKeyId]);
    keyId = existingKeyId;
  } else {
    keyId = randomUUID();
    await pool.query(
      "INSERT INTO api_keys(id,project_name,api_key,active,minute_limit,month_limit) VALUES(?,?,?,1,NULL,NULL)",
      [keyId, `Tahsilat · ${projectName}`, apiKey],
    );
  }

  await pool.query("DELETE FROM api_key_folders WHERE api_key_id=?", [keyId]);
  await pool.query("INSERT INTO api_key_folders(api_key_id,folder_id) VALUES(?,?)", [keyId, folderId]);

  await pool.query(
    `UPDATE ${identifier(meta.tableName)} SET ${identifier(meta.apiKeySql)}=?, ${identifier(meta.apiKeyIdSql)}=? WHERE id=?`,
    [apiKey, keyId, Number(companyId)],
  );

  return { apiKey, apiKeyId: keyId };
}

/** Anahtar yoksa üret; varsa olduğu gibi bırak */
export async function ensureCompanyApiKey(companyId: string) {
  if (!/^[1-9]\d*$/.test(companyId)) throw new InputError("Geçersiz firma id");
  const meta = await companyTableMeta();
  const [rows] = await pool.query<any[]>(
    `SELECT ${identifier(meta.apiKeySql)} AS apiKey, ${identifier(meta.apiKeyIdSql)} AS apiKeyId
     FROM ${identifier(meta.tableName)} WHERE id=? LIMIT 1`,
    [Number(companyId)],
  );
  if (!rows[0]) throw new InputError("Firma bulunamadı", 404);
  if (String(rows[0].apiKey || "").trim() && String(rows[0].apiKeyId || "").trim()) {
    return { apiKey: String(rows[0].apiKey), apiKeyId: String(rows[0].apiKeyId) };
  }
  return issueCompanyApiKey(companyId, { forceNew: true });
}

/** Tek satır sil (diğer satırlara dokunmaz). */
export async function adminDeleteTahsilatRow(resource: string, id: string) {
  if (!isTahsilatResource(resource)) {
    throw new InputError("Bilinmeyen Tahsilat kaynağı", 404);
  }
  if (!/^[1-9]\d*$/.test(String(id))) throw new InputError("Geçersiz kayıt id");

  const category = await ensureTahsilatResource(resource);
  const schema = await getSchema(category.id);
  const tableName =
    (schema.category as { tableName?: string }).tableName || category.table_name;
  if (!tableName) throw new InputError("Tablo adı bulunamadı", 500);

  // Firma siliniyorsa API anahtarı da kapatılır — yoksa silinen firmanın anahtarı veri çekmeye devam ederdi
  if (resource === "companies") {
    const meta = await companyTableMeta();
    const [found] = await pool.query<any[]>(
      `SELECT ${identifier(meta.apiKeyIdSql)} AS keyId FROM ${identifier(meta.tableName)} WHERE id=? LIMIT 1`,
      [Number(id)],
    );
    const keyId = String(found[0]?.keyId || "").trim();
    if (keyId) await pool.query("UPDATE api_keys SET active=0 WHERE id=?", [keyId]);
  }

  const [result] = await pool.query<any>(
    `DELETE FROM ${identifier(tableName)} WHERE id=?`,
    [Number(id)],
  );
  if (resource === "companies") invalidateCompanyAccessCache();
  if (!result?.affectedRows) throw new InputError("Kayıt bulunamadı veya silinemedi", 404);
  if (resource === "bins") invalidateBinCache();
  await recordTahsilatChange(
    resource,
    "delete",
    String(id),
    summarizeRow(resource, "delete", String(id), null),
  );
  return adminListTahsilat(resource);
}

/** Toplu yazım (ilçe toplu ekleme vb.) — yalnızca gönderilen satırlar eklenir/güncellenir; silme yok. */
export async function adminBulkUpsertTahsilat(
  resource: string,
  inputRows: Array<{
    id?: string | number | null;
    active?: boolean;
    data?: Record<string, unknown>;
  }>,
) {
  if (!Array.isArray(inputRows) || !inputRows.length) {
    throw new InputError("En az bir satır gerekli");
  }
  if (inputRows.length > 100000) throw new InputError("En fazla 100000 satır");
  // Firmalar tek tek yazılır: her yeni firma için API anahtarı üretimi gerekir (hızlı toplu yol bunu yapmaz)
  if (isTahsilatResource(resource) && resource !== "companies" && inputRows.every((r) => r && r.id == null)) {
    await bulkInsertTahsilatRows(resource, inputRows);
  } else {
    for (const row of inputRows) {
      await adminUpsertTahsilatRow(resource, row);
    }
  }
  return adminListTahsilat(resource);
}

/** Yalnızca yeni satırlar: şema bir kez okunur, parçalar halinde çoklu INSERT. BIN'lerde kayıtlı olanlar atlanır. */
async function bulkInsertTahsilatRows(
  resource: TahsilatResource,
  inputRows: Array<{ active?: boolean; data?: Record<string, unknown> }>,
) {
  const category = await ensureTahsilatResource(resource);
  const schema = await getSchema(category.id);
  const tableName =
    (schema.category as { tableName?: string }).tableName || category.table_name;
  if (!tableName) throw new InputError("Tablo adı bulunamadı", 500);

  const cols = schema.columns.map((c) => ({
    key: columnKey(c.name),
    sqlName: c.sqlName || c.name,
    fieldType: c.fieldType,
  }));
  const binCol = resource === "bins" ? cols.find((c) => c.key === "bin") : undefined;
  const seen = new Set<string>();
  if (binCol) {
    const binField = schema.columns.find((c) => columnKey(c.name) === "bin");
    for (const row of schema.rows) {
      seen.add(String(row.data?.[String(binField?.id)] ?? "").trim());
    }
  }

  const prepared: Array<{ active: number; values: Array<string | number | null> }> = [];
  for (const input of inputRows) {
    const incoming = new Map(
      Object.entries(input?.data && typeof input.data === "object" ? input.data : {}).map(
        ([k, v]) => [columnKey(k), v] as const,
      ),
    );
    if (binCol) {
      const bin = String(incoming.get("bin") ?? "").trim();
      if (!bin || seen.has(bin)) continue;
      seen.add(bin);
    }
    prepared.push({
      active: input?.active === false ? 0 : 1,
      values: cols.map((c) => toSqlValue(incoming.get(c.key), c.fieldType)),
    });
  }

  const names = ["active", ...cols.map((c) => c.sqlName)].map(identifier).join(",");
  const one = `(${["?", ...cols.map(() => "?")].join(",")})`;
  const CHUNK = 500;
  for (let i = 0; i < prepared.length; i += CHUNK) {
    const part = prepared.slice(i, i + CHUNK);
    await pool.query(
      `INSERT INTO ${identifier(tableName)} (${names}) VALUES ${part.map(() => one).join(",")}`,
      part.flatMap((p) => [p.active, ...p.values]),
    );
  }
  if (resource === "bins") invalidateBinCache();
  await recordTahsilatChange(
    resource,
    "create",
    "",
    `${resource}: ${prepared.length} kayıt toplu eklendi`,
  );
}
