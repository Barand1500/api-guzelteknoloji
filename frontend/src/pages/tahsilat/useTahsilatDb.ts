import { useCallback, useEffect, useRef, useState } from "react";
import {
  bulkUpsertTahsilat,
  createTahsilatRow,
  deleteTahsilatRow,
  fetchTahsilatResource,
  readTahsilatPageSize,
  updateTahsilatRow,
  type TahsilatAdminRow,
  type TahsilatResource,
} from "./tahsilatApi";

/** Tahsilat sayfaları: MySQL — tekil ekle/güncelle/sil (kalıcı) */
const listCacheKey = (resource: string) => `gtk_tahsilat_cache:${resource}`;

function readListCache(resource: string): { rows: TahsilatAdminRow[]; total: number } | null {
  try {
    const raw = sessionStorage.getItem(listCacheKey(resource));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { rows?: TahsilatAdminRow[]; total?: number };
    if (!Array.isArray(parsed.rows) || !parsed.rows.length) return null;
    return { rows: parsed.rows, total: Number(parsed.total) || parsed.rows.length };
  } catch {
    return null;
  }
}

function writeListCache(resource: string, rows: TahsilatAdminRow[], total: number) {
  try {
    sessionStorage.setItem(
      listCacheKey(resource),
      JSON.stringify({ rows: rows.slice(0, 150), total }),
    );
  } catch {
    /* kota dolu */
  }
}

function mergeRows(prev: TahsilatAdminRow[], chunk: TahsilatAdminRow[]) {
  if (!chunk.length) return prev;
  const seen = new Set(prev.map((r) => r.id));
  const add = chunk.filter((r) => !seen.has(r.id));
  return add.length ? [...prev, ...add] : prev;
}

export function useTahsilatDb(token: string, resource: TahsilatResource) {
  const cached = readListCache(resource);
  const [rows, setRows] = useState<TahsilatAdminRow[]>(cached?.rows ?? []);
  const [total, setTotal] = useState(cached?.total ?? 0);
  const [loading, setLoading] = useState(!cached);
  const [loadingMore, setLoadingMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const ticketRef = useRef(0);

  const reload = useCallback(async () => {
    const ticket = ++ticketRef.current;
    const hadCache = Boolean(readListCache(resource)?.rows.length);
    if (!hadCache) setLoading(true);
    setLoadingMore(false);
    setError("");
    try {
      const pageSize = readTahsilatPageSize();
      const first = await fetchTahsilatResource(token, resource, { limit: pageSize, offset: 0 });
      if (ticket !== ticketRef.current) return;
      const firstRows = first.rows || [];
      const all = first.total ?? firstRows.length;
      setRows(firstRows);
      setTotal(all);
      writeListCache(resource, firstRows, all);
      setLoading(false);
      if (firstRows.length >= all) return;
      setLoadingMore(true);
      let offset = firstRows.length;
      let acc = firstRows;
      while (offset < all && ticket === ticketRef.current) {
        const more = await fetchTahsilatResource(token, resource, { limit: 250, offset });
        if (ticket !== ticketRef.current) return;
        const chunk = more.rows || [];
        if (!chunk.length) break;
        acc = mergeRows(acc, chunk);
        setRows(acc);
        if (typeof more.total === "number") setTotal(more.total);
        offset += chunk.length;
      }
      if (ticket === ticketRef.current) writeListCache(resource, acc, all);
    } catch (err) {
      if (ticket !== ticketRef.current) return;
      setError(err instanceof Error ? err.message : "Yükleme başarısız");
      if (!hadCache) {
        setRows([]);
        setTotal(0);
      }
    } finally {
      if (ticket === ticketRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [token, resource]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const saveRow = useCallback(
    async (row: TahsilatAdminRow) => {
      const ticket = ++ticketRef.current;
      setSaving(true);
      setLoadingMore(false);
      setError("");
      try {
        const payload = { active: row.active !== false, data: row.data };
        const isDbId = /^[1-9]\d*$/.test(row.id);
        const data = isDbId
          ? await updateTahsilatRow(token, resource, row.id, payload)
          : await createTahsilatRow(token, resource, payload);
        if (ticket !== ticketRef.current) return data.rows;
        setRows(data.rows || []);
        setTotal((data.rows || []).length);
        return data.rows;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Kayıt başarısız";
        setError(message);
        throw err;
      } finally {
        setSaving(false);
      }
    },
    [token, resource],
  );

  const removeRow = useCallback(
    async (id: string) => {
      const ticket = ++ticketRef.current;
      setSaving(true);
      setLoadingMore(false);
      setError("");
      try {
        if (!/^[1-9]\d*$/.test(id)) {
          setRows((prev) => prev.filter((r) => r.id !== id));
          return;
        }
        const data = await deleteTahsilatRow(token, resource, id);
        if (ticket !== ticketRef.current) return data.rows;
        setRows(data.rows || []);
        setTotal((data.rows || []).length);
        return data.rows;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Silme başarısız";
        setError(message);
        throw err;
      } finally {
        setSaving(false);
      }
    },
    [token, resource],
  );

  /** Toplu ekleme — mevcut satırları silmez */
  const persistBulk = useCallback(
    async (next: TahsilatAdminRow[]) => {
      const ticket = ++ticketRef.current;
      setSaving(true);
      setLoadingMore(false);
      setError("");
      try {
        const data = await bulkUpsertTahsilat(
          token,
          resource,
          next.map((r) => ({
            id: /^[1-9]\d*$/.test(r.id) ? r.id : undefined,
            active: r.active !== false,
            data: r.data,
          })),
        );
        if (ticket !== ticketRef.current) return data.rows;
        setRows(data.rows || []);
        setTotal((data.rows || []).length);
        return data.rows;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Toplu kayıt başarısız";
        setError(message);
        throw err;
      } finally {
        setSaving(false);
      }
    },
    [token, resource],
  );

  return {
    rows,
    setRows,
    total,
    loading,
    loadingMore,
    saving,
    error,
    setError,
    reload,
    saveRow,
    removeRow,
    persistBulk,
    /** @deprecated use saveRow / removeRow */
    persist: persistBulk,
  };
}

export function str(row: TahsilatAdminRow, key: string) {
  const v = row.data[key];
  return v == null ? "" : String(v);
}
