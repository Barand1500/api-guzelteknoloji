import { Router } from "express";
import { requireAuth } from "./auth.js";
import { identifier, initDatabase, pool, type CategoryRow, type ColumnRow } from "./database.js";

export const searchRoutes = Router();

type SearchResult = { id: string; kind: "category" | "column" | "row" | "key"; title: string; subtitle: string; categoryId?: number };

/** Satır araması yalnızca düz metin/sayı/tarih sütunlarında yapılır (görsel, base64, ilişki sütunları taranmaz) */
const SEARCHABLE_TYPES = new Set(["text", "number", "integer", "float", "date", "boolean_text"]);
const MAX_COLUMNS_PER_TABLE = 12;
const ROWS_PER_CATEGORY = 8;
const PARALLEL_TABLES = 4;
const MAX_RESULTS = 100;

searchRoutes.get("/admin/search", requireAuth, async (request, response) => {
  await initDatabase();
  const query = String(request.query.q || "").trim().slice(0, 120);
  if (query.length < 2) return response.json({ success: true, data: [] });
  const lowered = query.toLocaleLowerCase("tr-TR");
  const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
  const results: SearchResult[] = [];
  const [categories] = await pool.query<CategoryRow[]>("SELECT * FROM api_categories ORDER BY name");
  const [columns] = await pool.query<ColumnRow[]>("SELECT * FROM api_category_columns ORDER BY category_id,position,id");

  // Önce ucuz eşleşmeler: kategori ve sütun adları (veritabanına gitmez)
  const rowTargets: { category: CategoryRow; fields: ColumnRow[] }[] = [];
  for (const category of categories) {
    const fields = columns.filter(field => field.category_id === category.id);
    if (`${category.name} ${category.slug} ${category.table_name}`.toLocaleLowerCase("tr-TR").includes(lowered)) {
      results.push({ id: `category-${category.id}`, kind: "category", title: category.name, subtitle: `Kategori · /api/categories/${category.slug}`, categoryId: category.id });
    }
    for (const field of fields) if (`${field.name} ${field.sql_name}`.toLocaleLowerCase("tr-TR").includes(lowered)) {
      results.push({ id: `column-${field.id}`, kind: "column", title: field.name, subtitle: `${category.name} · Sütun`, categoryId: category.id });
    }
    if (category.table_name) rowTargets.push({ category, fields });
  }

  // Satır aramaları birkaç tabloyu aynı anda çalıştırır; yeterli sonuç toplanınca kalan tablolar atlanır
  const searchTable = async ({ category, fields }: { category: CategoryRow; fields: ColumnRow[] }): Promise<SearchResult[]> => {
    const searchable = fields.filter(field => field.sql_name && SEARCHABLE_TYPES.has(field.field_type)).slice(0, MAX_COLUMNS_PER_TABLE);
    const expressions = searchable.map(field => `CAST(${identifier(field.sql_name!)} AS CHAR) LIKE ?`);
    const values: unknown[] = searchable.map(() => pattern);
    if (/^\d{1,18}$/.test(query)) { expressions.unshift("id = ?"); values.unshift(Number(query)); }
    if (!expressions.length) return [];
    const [rows] = await pool.query<any[]>(
      `SELECT * FROM ${identifier(category.table_name!)} WHERE ${expressions.join(" OR ")} ORDER BY id LIMIT ${ROWS_PER_CATEGORY}`,
      values,
    );
    const found: SearchResult[] = [];
    for (const row of rows) {
      const matchingField = searchable.find(field => String(row[field.sql_name!] ?? "").toLocaleLowerCase("tr-TR").includes(lowered));
      const labelField = fields.find(field => field.field_type === "text") || matchingField;
      const title = String(labelField ? row[labelField.sql_name!] || `Kayıt #${row.id}` : `Kayıt #${row.id}`);
      found.push({ id: `row-${category.id}-${row.id}`, kind: "row", title, subtitle: `${category.name} · Kayıt #${row.id}${matchingField && matchingField !== labelField ? ` · ${matchingField.name}: ${String(row[matchingField.sql_name!]).slice(0, 48)}` : ""}`, categoryId: category.id });
    }
    return found;
  };
  for (let i = 0; i < rowTargets.length && results.length < MAX_RESULTS; i += PARALLEL_TABLES) {
    const batch = await Promise.all(rowTargets.slice(i, i + PARALLEL_TABLES).map(target => searchTable(target).catch(() => [] as SearchResult[])));
    for (const found of batch) results.push(...found);
  }

  const [keys] = await pool.query<any[]>("SELECT id,project_name,api_key FROM api_keys WHERE project_name LIKE ? OR api_key LIKE ? ORDER BY created_at DESC LIMIT 20", [pattern, pattern]);
  for (const key of keys) results.push({ id: `key-${key.id}`, kind: "key", title: key.project_name, subtitle: "API anahtarı" });
  response.json({ success: true, data: results.slice(0, MAX_RESULTS) });
});
