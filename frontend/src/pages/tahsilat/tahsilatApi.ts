/** Tahsilat panel ↔ /admin/tahsilat/:resource (MySQL) */
import { request } from "../../shared/api";

export type TahsilatResource =
  | "bins"
  | "banks"
  | "countries"
  | "provinces"
  | "districts"
  | "neighborhoods"
  | "card-types"
  | "card-kinds"
  | "card-brands"
  | "virtual-pos"
  | "currencies"
  | "tax-offices"
  | "modules"
  | "template-vars"
  | "companies";

export type TahsilatAdminRow = {
  id: string;
  active: boolean;
  data: Record<string, string | number | boolean | null>;
};

export type TahsilatListPayload = {
  resource: TahsilatResource;
  category: { id: number; name: string; slug: string; tableName?: string };
  columns: Array<{ id: number; name: string; fieldType: string }>;
  rows: TahsilatAdminRow[];
  /** Sunucudaki toplam satır (sayfalı istekte) */
  total?: number;
  /** active=1 sayısı */
  active?: number;
};

export const TAHSILAT_PAGE_SIZES = [10, 25, 50, 100] as const;

export function readTahsilatPageSize(): number {
  try {
    const n = Number(localStorage.getItem("tt-pagesize"));
    if ((TAHSILAT_PAGE_SIZES as readonly number[]).includes(n)) return n;
  } catch {
    /* gizli sekme */
  }
  return 10;
}

export function writeTahsilatPageSize(n: number) {
  try {
    localStorage.setItem("tt-pagesize", String(n));
  } catch {
    /* yoksay */
  }
}

export async function fetchTahsilatResource(
  token: string,
  resource: TahsilatResource,
  page?: { limit: number; offset: number },
) {
  const q = page ? `?limit=${page.limit}&offset=${page.offset}` : "";
  return request<TahsilatListPayload>(`/admin/tahsilat/${resource}${q}`, token);
}

export async function createTahsilatRow(
  token: string,
  resource: TahsilatResource,
  row: { active?: boolean; data: Record<string, unknown> },
) {
  return request<TahsilatListPayload>(`/admin/tahsilat/${resource}`, token, {
    method: "POST",
    body: JSON.stringify(row),
  });
}

export async function updateTahsilatRow(
  token: string,
  resource: TahsilatResource,
  id: string,
  row: { active?: boolean; data: Record<string, unknown> },
) {
  return request<TahsilatListPayload>(`/admin/tahsilat/${resource}/${id}`, token, {
    method: "PUT",
    body: JSON.stringify(row),
  });
}

export async function deleteTahsilatRow(token: string, resource: TahsilatResource, id: string) {
  return request<TahsilatListPayload>(`/admin/tahsilat/${resource}/${id}`, token, {
    method: "DELETE",
  });
}

export async function bulkUpsertTahsilat(
  token: string,
  resource: TahsilatResource,
  rows: Array<{ id?: string; active?: boolean; data: Record<string, unknown> }>,
) {
  return request<TahsilatListPayload>(`/admin/tahsilat/${resource}`, token, {
    method: "PUT",
    body: JSON.stringify({ rows }),
  });
}

/** Firma için gtk_ anahtarı üret / yenile — AnyPay X-API-Key */
export async function issueCompanyApiKey(token: string, companyId: string, rotate = true) {
  return request<{ apiKey: string; apiKeyId: string; rows: TahsilatAdminRow[] }>(
    `/admin/tahsilat/companies/${companyId}/api-key`,
    token,
    { method: "POST", body: JSON.stringify({ rotate }) },
  );
}

export function field(row: TahsilatAdminRow, key: string): string {
  const v = row.data[key];
  return v == null ? "" : String(v);
}
