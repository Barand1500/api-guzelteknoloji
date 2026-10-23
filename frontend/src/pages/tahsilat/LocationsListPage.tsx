import gsap from "gsap";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Globe2, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  createTahsilatRow,
  deleteTahsilatRow,
  fetchTahsilatResource,
  readTahsilatPageSize,
  updateTahsilatRow,
  type TahsilatAdminRow,
  type TahsilatResource,
} from "./tahsilatApi";
import { str } from "./useTahsilatDb";
import { TahsilatDataTable, type TahsilatTableColumn } from "./widgets/TahsilatDataTable";
import "./binList.css";

type Level = "Ülke" | "Şehir" | "İlçe" | "Mahalle";

type LocRow = {
  key: string;
  level: Level;
  resource: "countries" | "provinces" | "districts" | "neighborhoods";
  id: string;
  active: boolean;
  country: string;
  city: string;
  district: string;
  neighborhood: string;
  postalCode: string;
};

type FormState = {
  level: Level;
  country: string;
  city: string;
  district: string;
  neighborhood: string;
  postalCode: string;
  active: boolean;
};

const emptyForm: FormState = {
  level: "Şehir",
  country: "Türkiye",
  city: "",
  district: "",
  neighborhood: "",
  postalCode: "",
  active: true,
};

type Props = { token: string };

function trKey(value: string) {
  return value.trim().toLocaleLowerCase("tr-TR");
}

/** Lokasyonlar — Ülke / Şehir / İlçe / Mahalle tek tablo */
export default function LocationsListPage({ token }: Props) {
  const [countries, setCountries] = useState<TahsilatAdminRow[]>([]);
  const [provinces, setProvinces] = useState<TahsilatAdminRow[]>([]);
  const [districts, setDistricts] = useState<TahsilatAdminRow[]>([]);
  const [neighborhoods, setNeighborhoods] = useState<TahsilatAdminRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [dbError, setDbError] = useState("");
  const [filterLevel, setFilterLevel] = useState<"" | Level>("");
  const [filterCountry, setFilterCountry] = useState("");
  const [filterCity, setFilterCity] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editRow, setEditRow] = useState<LocRow | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [error, setError] = useState("");
  const [deleteRow, setDeleteRow] = useState<LocRow | null>(null);
  const [busy, setBusy] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);

  const loadGen = useRef(0);

  const reload = useCallback(async () => {
    const ticket = ++loadGen.current;
    setLoading(true);
    setLoadingMore(false);
    setDbError("");
    const pageSize = readTahsilatPageSize();
    const stale = () => ticket !== loadGen.current;
    try {
      const [c, p, d, n] = await Promise.all([
        fetchTahsilatResource(token, "countries", { limit: pageSize, offset: 0 }),
        fetchTahsilatResource(token, "provinces", { limit: pageSize, offset: 0 }),
        fetchTahsilatResource(token, "districts", { limit: pageSize, offset: 0 }),
        fetchTahsilatResource(token, "neighborhoods", { limit: pageSize, offset: 0 }),
      ]);
      if (stale()) return;
      let countryRows = c.rows || [];
      // İlk açılışta Türkiye yoksa oluştur
      if (!countryRows.some((r) => trKey(str(r, "name")) === "türkiye")) {
        try {
          const created = await createTahsilatRow(token, "countries", {
            active: true,
            data: { name: "Türkiye" },
          });
          countryRows = created.rows || countryRows;
        } catch {
          /* yok say — kullanıcı ekler */
        }
      }
      setCountries(countryRows);
      setProvinces(p.rows || []);
      setDistricts(d.rows || []);
      setNeighborhoods(n.rows || []);
      const totals = [c, p, d, n].map((x) => x.total ?? (x.rows || []).length);
      setTotal(totals.reduce((s, n) => s + n, 0) + Math.max(0, countryRows.length - (c.rows || []).length));
      setLoading(false);

      const rest: Array<[TahsilatResource, TahsilatAdminRow[], number, (rows: TahsilatAdminRow[]) => void]> = [
        ["countries", countryRows, c.total ?? countryRows.length, setCountries],
        ["provinces", p.rows || [], p.total ?? (p.rows || []).length, setProvinces],
        ["districts", d.rows || [], d.total ?? (d.rows || []).length, setDistricts],
        ["neighborhoods", n.rows || [], n.total ?? (n.rows || []).length, setNeighborhoods],
      ];
      const pending = rest.filter(([, rows, all]) => rows.length < all);
      if (!pending.length) return;
      setLoadingMore(true);
      await Promise.all(
        pending.map(async ([resource, startRows, all, apply]) => {
          let acc = startRows;
          let offset = startRows.length;
          let totalN = all;
          while (offset < totalN && !stale()) {
            const more = await fetchTahsilatResource(token, resource, { limit: 250, offset });
            if (stale()) return;
            const chunk = more.rows || [];
            if (!chunk.length) break;
            const seen = new Set(acc.map((r) => r.id));
            acc = [...acc, ...chunk.filter((r) => !seen.has(r.id))];
            apply(acc);
            if (typeof more.total === "number") totalN = more.total;
            offset += chunk.length;
          }
        }),
      );
    } catch (err) {
      if (stale()) return;
      setDbError(err instanceof Error ? err.message : "Lokasyonlar yüklenemedi");
      setCountries([]);
      setProvinces([]);
      setDistricts([]);
      setNeighborhoods([]);
      setTotal(0);
    } finally {
      if (!stale()) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [token]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const anyModal = modalOpen || Boolean(deleteRow);

  useEffect(() => {
    if (!anyModal) return;
    if (modalRef.current) {
      gsap.fromTo(
        modalRef.current,
        { autoAlpha: 0, y: 14, scale: 0.98 },
        { autoAlpha: 1, y: 0, scale: 1, duration: 0.26, ease: "power2.out" },
      );
    }
  }, [anyModal, modalOpen, deleteRow]);

  useEffect(() => {
    if (!anyModal) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModalOpen(false);
        setDeleteRow(null);
        setEditRow(null);
        setError("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anyModal]);

  const countryNames = useMemo(
    () =>
      countries
        .map((r) => str(r, "name"))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b, "tr")),
    [countries],
  );

  const cityNames = useMemo(() => {
    const list = provinces
      .filter((r) => !filterCountry || trKey(str(r, "country") || "Türkiye") === trKey(filterCountry))
      .map((r) => str(r, "name"))
      .filter(Boolean);
    return [...new Set(list)].sort((a, b) => a.localeCompare(b, "tr"));
  }, [provinces, filterCountry]);

  const tableRows = useMemo(() => {
    const provinceById = new Map(provinces.map((p) => [p.id, p]));
    const provinceByName = new Map(provinces.map((p) => [trKey(str(p, "name")), p]));
    const districtById = new Map(districts.map((d) => [d.id, d]));
    const rows: LocRow[] = [];

    for (const c of countries) {
      const name = str(c, "name");
      if (!name) continue;
      rows.push({
        key: `country-${c.id}`,
        level: "Ülke",
        resource: "countries",
        id: c.id,
        active: c.active !== false,
        country: name,
        city: "",
        district: "",
        neighborhood: "",
        postalCode: "",
      });
    }

    for (const p of provinces) {
      const city = str(p, "name");
      if (!city) continue;
      rows.push({
        key: `city-${p.id}`,
        level: "Şehir",
        resource: "provinces",
        id: p.id,
        active: p.active !== false,
        country: str(p, "country") || "Türkiye",
        city,
        district: "",
        neighborhood: "",
        postalCode: "",
      });
    }

    for (const d of districts) {
      const district = str(d, "name");
      if (!district) continue;
      const provinceName = str(d, "province");
      const prov =
        provinceById.get(String(d.data.provinceId || "")) ||
        provinceByName.get(trKey(provinceName));
      rows.push({
        key: `district-${d.id}`,
        level: "İlçe",
        resource: "districts",
        id: d.id,
        active: d.active !== false,
        country: prov ? str(prov, "country") || "Türkiye" : "Türkiye",
        city: provinceName || (prov ? str(prov, "name") : ""),
        district,
        neighborhood: "",
        postalCode: "",
      });
    }

    for (const n of neighborhoods) {
      const neighborhood = str(n, "name");
      if (!neighborhood) continue;
      const districtName = str(n, "district");
      const provinceName = str(n, "province");
      const dist =
        districtById.get(String(n.data.districtId || "")) ||
        districts.find(
          (d) =>
            trKey(str(d, "name")) === trKey(districtName) &&
            trKey(str(d, "province")) === trKey(provinceName),
        );
      const provName = provinceName || (dist ? str(dist, "province") : "");
      const prov =
        provinceByName.get(trKey(provName)) ||
        (dist ? provinceById.get(String(dist.data.provinceId || "")) : undefined);
      rows.push({
        key: `neighborhood-${n.id}`,
        level: "Mahalle",
        resource: "neighborhoods",
        id: n.id,
        active: n.active !== false,
        country: prov ? str(prov, "country") || "Türkiye" : "Türkiye",
        city: provName || (prov ? str(prov, "name") : ""),
        district: districtName || (dist ? str(dist, "name") : ""),
        neighborhood,
        postalCode: str(n, "postalCode"),
      });
    }

    return rows
      .filter((r) => !filterLevel || r.level === filterLevel)
      .filter((r) => !filterCountry || trKey(r.country) === trKey(filterCountry))
      .filter((r) => !filterCity || trKey(r.city) === trKey(filterCity))
      .sort((a, b) => {
        const c = a.country.localeCompare(b.country, "tr");
        if (c) return c;
        const s = a.city.localeCompare(b.city, "tr");
        if (s) return s;
        const d = a.district.localeCompare(b.district, "tr");
        if (d) return d;
        return a.neighborhood.localeCompare(b.neighborhood, "tr");
      });
  }, [countries, provinces, districts, neighborhoods, filterLevel, filterCountry, filterCity]);

  function countryIdByName(name: string) {
    const hit = countries.find((r) => trKey(str(r, "name")) === trKey(name));
    return hit?.id || "";
  }

  function provinceIdByName(name: string) {
    const hit = provinces.find((r) => trKey(str(r, "name")) === trKey(name));
    return hit?.id || "";
  }

  function districtIdByNames(city: string, district: string) {
    const hit = districts.find(
      (r) => trKey(str(r, "province")) === trKey(city) && trKey(str(r, "name")) === trKey(district),
    );
    return hit?.id || "";
  }

  function openCreate(level: Level = "Şehir") {
    setEditRow(null);
    setForm({
      ...emptyForm,
      level,
      country: filterCountry || countryNames[0] || "Türkiye",
      city: filterCity || "",
    });
    setError("");
    setModalOpen(true);
  }

  function openEdit(row: LocRow) {
    setEditRow(row);
    setForm({
      level: row.level,
      country: row.country || "Türkiye",
      city: row.city,
      district: row.district,
      neighborhood: row.neighborhood,
      postalCode: row.postalCode,
      active: row.active,
    });
    setError("");
    setModalOpen(true);
  }

  async function ensureCountry(name: string): Promise<{ id: string; name: string }> {
    const trimmed = name.trim() || "Türkiye";
    const existing = countries.find((r) => trKey(str(r, "name")) === trKey(trimmed));
    if (existing) return { id: existing.id, name: str(existing, "name") };
    const data = await createTahsilatRow(token, "countries", {
      active: true,
      data: { name: trimmed },
    });
    setCountries(data.rows || []);
    const hit = (data.rows || []).find((r) => trKey(str(r, "name")) === trKey(trimmed));
    return { id: hit?.id || "", name: trimmed };
  }

  async function onSave() {
    const countryName = form.country.trim() || "Türkiye";
    const city = form.city.trim();
    const district = form.district.trim();
    const neighborhood = form.neighborhood.trim();
    const postalCode = form.postalCode.replace(/\D/g, "").slice(0, 10);

    if (form.level === "Ülke" && !countryName) {
      setError("Ülke adı gerekli.");
      return;
    }
    if (form.level === "Şehir" && !city) {
      setError("Şehir adı gerekli.");
      return;
    }
    if (form.level === "İlçe") {
      if (!city) {
        setError("Şehir seçin.");
        return;
      }
      if (!district) {
        setError("İlçe adı gerekli.");
        return;
      }
    }
    if (form.level === "Mahalle") {
      if (!city || !district) {
        setError("Şehir ve ilçe gerekli.");
        return;
      }
      if (!neighborhood) {
        setError("Mahalle adı gerekli.");
        return;
      }
    }

    setBusy(true);
    setError("");
    try {
      if (form.level === "Ülke") {
        const payload = { active: form.active, data: { name: countryName } };
        if (editRow) await updateTahsilatRow(token, "countries", editRow.id, payload);
        else await createTahsilatRow(token, "countries", payload);
      } else if (form.level === "Şehir") {
        const country = await ensureCountry(countryName);
        const payload = {
          active: form.active,
          data: {
            name: city,
            country: country.name,
            countryId: Number(country.id) || 0,
          },
        };
        if (editRow) await updateTahsilatRow(token, "provinces", editRow.id, payload);
        else await createTahsilatRow(token, "provinces", payload);
      } else if (form.level === "İlçe") {
        const pid = Number(provinceIdByName(city)) || 0;
        if (!pid) {
          setError("Önce şehri ekleyin.");
          setBusy(false);
          return;
        }
        const payload = {
          active: form.active,
          data: { name: district, province: city, provinceId: pid },
        };
        if (editRow) await updateTahsilatRow(token, "districts", editRow.id, payload);
        else await createTahsilatRow(token, "districts", payload);
      } else {
        const pid = Number(provinceIdByName(city)) || 0;
        const did = Number(districtIdByNames(city, district)) || 0;
        if (!pid || !did) {
          setError("Önce şehir ve ilçeyi ekleyin.");
          setBusy(false);
          return;
        }
        const payload = {
          active: form.active,
          data: {
            name: neighborhood,
            district,
            districtId: did,
            province: city,
            provinceId: pid,
            postalCode,
          },
        };
        if (editRow) await updateTahsilatRow(token, "neighborhoods", editRow.id, payload);
        else await createTahsilatRow(token, "neighborhoods", payload);
      }
      setModalOpen(false);
      setEditRow(null);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kayıt yazılamadı.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleteRow) return;
    setBusy(true);
    try {
      await deleteTahsilatRow(token, deleteRow.resource, deleteRow.id);
      setDeleteRow(null);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Silme başarısız.");
    } finally {
      setBusy(false);
    }
  }

  const tableColumns: TahsilatTableColumn<LocRow>[] = [
    {
      id: "level",
      label: "Seviye",
      accessor: (r) => r.level,
      render: (row) => <span className="vpos-status on">{row.level}</span>,
    },
    { id: "country", label: "Ülke", accessor: (r) => r.country || "—" },
    { id: "city", label: "Şehir", accessor: (r) => r.city || "—" },
    { id: "district", label: "İlçe", accessor: (r) => r.district || "—" },
    { id: "neighborhood", label: "Mahalle", accessor: (r) => r.neighborhood || "—" },
    {
      id: "postalCode",
      label: "Posta Kodu",
      mono: true,
      accessor: (r) => r.postalCode || "—",
    },
    {
      id: "status",
      label: "Durum",
      accessor: (r) => (r.active ? "Aktif" : "Pasif"),
      render: (row) => (
        <span className={`vpos-status ${row.active ? "on" : "off"}`}>
          {row.active ? <Check size={14} strokeWidth={2.4} /> : null}
          {row.active ? "Aktif" : "Pasif"}
        </span>
      ),
    },
    {
      id: "actions",
      label: "İşlemler",
      hideable: false,
      filterable: false,
      align: "right",
      accessor: () => "",
      render: (row) => (
        <div className="bin-actions">
          <button type="button" className="bin-icon-btn" onClick={() => openEdit(row)}>
            <Pencil size={16} />
          </button>
          <button type="button" className="bin-icon-btn danger" onClick={() => setDeleteRow(row)}>
            <Trash2 size={16} />
          </button>
        </div>
      ),
    },
  ];

  const districtOptions = useMemo(() => {
    if (!form.city) return [] as string[];
    return districts
      .filter((d) => trKey(str(d, "province")) === trKey(form.city))
      .map((d) => str(d, "name"))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, "tr"));
  }, [districts, form.city]);

  return (
    <div className="bin-page">
      <div className="bin-page-head">
        <div className="bin-page-head-copy">
          <h1>
            <Globe2
              size={26}
              strokeWidth={2}
              style={{ display: "inline", marginRight: 10, verticalAlign: -4 }}
            />
            Lokasyonlar
          </h1>
        </div>
        <div className="bin-head-actions">
          <button type="button" className="bin-add secondary" onClick={() => openCreate("Ülke")} disabled={loading}>
            <Plus size={16} />
            Ülke
          </button>
          <button type="button" className="bin-add secondary" onClick={() => openCreate("Şehir")} disabled={loading}>
            <Plus size={16} />
            Şehir
          </button>
          <button type="button" className="bin-add secondary" onClick={() => openCreate("İlçe")} disabled={loading}>
            <Plus size={16} />
            İlçe
          </button>
          <button type="button" className="bin-add" onClick={() => openCreate("Mahalle")} disabled={loading}>
            <Plus size={18} />
            Mahalle
          </button>
        </div>
      </div>

      <p className="bin-hint">
        MySQL — <code>/v1/tahsilat/countries</code> · <code>provinces</code> · <code>districts</code> ·{" "}
        <code>neighborhoods</code>
      </p>

      {dbError ? (
        <p className="bin-hint" style={{ color: "#be123c" }} role="alert">
          {dbError}
        </p>
      ) : null}

      <TahsilatDataTable
        rows={tableRows}
        columns={tableColumns}
        getRowId={(r) => r.key}
        storageKey="tahsilat-locations"
        searchPlaceholder="Ülke, şehir, ilçe veya mahalle ara…"
        loading={loading}
        loadingMore={loadingMore}
        totalCount={total}
        emptyTitle="Henüz lokasyon yok"
        emptyHint="Ülke / şehir / ilçe / mahalle ekleyin veya Excel'den içe aktarın."
        exportFileName="lokasyonlar"
        toolbarStart={
          <div className="bin-toolbar-left">
            <select
              className="bin-filter-select"
              value={filterLevel}
              onChange={(e) => setFilterLevel(e.target.value as "" | Level)}
              aria-label="Seviye filtre"
            >
              <option value="">Tüm seviyeler</option>
              <option value="Ülke">Ülke</option>
              <option value="Şehir">Şehir</option>
              <option value="İlçe">İlçe</option>
              <option value="Mahalle">Mahalle</option>
            </select>
            <select
              className="bin-filter-select"
              value={filterCountry}
              onChange={(e) => {
                setFilterCountry(e.target.value);
                setFilterCity("");
              }}
              aria-label="Ülke filtre"
            >
              <option value="">Tüm ülkeler</option>
              {countryNames.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <select
              className="bin-filter-select"
              value={filterCity}
              onChange={(e) => setFilterCity(e.target.value)}
              aria-label="Şehir filtre"
            >
              <option value="">Tüm şehirler</option>
              {cityNames.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        }
        excelImport={{
          title: "Lokasyon Excel içe aktar",
          templateFileName: "lokasyonlar-sablon.xlsx",
          columns: [
            { key: "country", label: "Ülke", aliases: ["ülke adı"] },
            { key: "city", label: "Şehir", aliases: ["il", "il adı", "şehir adı"], required: true },
            { key: "district", label: "İlçe", aliases: ["ilçe", "ilçe adı"] },
            { key: "neighborhood", label: "Mahalle", aliases: ["mahalle adı"] },
            {
              key: "postalCode",
              label: "Posta Kodu",
              aliases: ["posta kodu", "postakodu", "zip", "pk"],
            },
          ],
          validateRow: (cells) => (!cells.city.trim() ? "Şehir gerekli" : null),
          mapRow: (cells) => ({
            key: `import-${cells.country}-${cells.city}-${cells.district}-${cells.neighborhood}`,
            level: cells.neighborhood.trim()
              ? ("Mahalle" as const)
              : cells.district.trim()
                ? ("İlçe" as const)
                : ("Şehir" as const),
            resource: "provinces" as const,
            id: "",
            active: true,
            country: cells.country.trim() || "Türkiye",
            city: cells.city.trim(),
            district: cells.district.trim(),
            neighborhood: cells.neighborhood.trim(),
            postalCode: cells.postalCode.replace(/\D/g, "").slice(0, 10),
          }),
          onConfirm: async (imported) => {
            // Ülke → şehir → ilçe → mahalle zinciri
            const countryCache = new Map<string, string>();
            for (const c of countries) countryCache.set(trKey(str(c, "name")), c.id);

            for (const row of imported) {
              const countryName = row.country || "Türkiye";
              let countryId = countryCache.get(trKey(countryName)) || "";
              if (!countryId) {
                const created = await createTahsilatRow(token, "countries", {
                  active: true,
                  data: { name: countryName },
                });
                const hit = (created.rows || []).find((r) => trKey(str(r, "name")) === trKey(countryName));
                countryId = hit?.id || "";
                if (countryId) countryCache.set(trKey(countryName), countryId);
                setCountries(created.rows || []);
              }

              const cityKey = trKey(row.city);
              let province = provinces.find((p) => trKey(str(p, "name")) === cityKey);
              if (!province) {
                const created = await createTahsilatRow(token, "provinces", {
                  active: true,
                  data: {
                    name: row.city,
                    country: countryName,
                    countryId: Number(countryId) || 0,
                  },
                });
                setProvinces(created.rows || []);
                province = (created.rows || []).find((p) => trKey(str(p, "name")) === cityKey);
              }

              if (!row.district || !province) continue;
              const distKey = `${trKey(row.city)}|${trKey(row.district)}`;
              let district = districts.find(
                (d) => `${trKey(str(d, "province"))}|${trKey(str(d, "name"))}` === distKey,
              );
              if (!district) {
                const created = await createTahsilatRow(token, "districts", {
                  active: true,
                  data: {
                    name: row.district,
                    province: row.city,
                    provinceId: Number(province.id) || 0,
                  },
                });
                setDistricts(created.rows || []);
                district = (created.rows || []).find(
                  (d) => `${trKey(str(d, "province"))}|${trKey(str(d, "name"))}` === distKey,
                );
              }

              if (!row.neighborhood || !district) continue;
              const nKey = `${distKey}|${trKey(row.neighborhood)}`;
              const exists = neighborhoods.some(
                (n) =>
                  `${trKey(str(n, "province"))}|${trKey(str(n, "district"))}|${trKey(str(n, "name"))}` ===
                  nKey,
              );
              if (exists) continue;
              await createTahsilatRow(token, "neighborhoods", {
                active: true,
                data: {
                  name: row.neighborhood,
                  district: row.district,
                  districtId: Number(district.id) || 0,
                  province: row.city,
                  provinceId: Number(province.id) || 0,
                  postalCode: row.postalCode || "",
                },
              });
            }
            await reload();
            setDbError("");
          },
        }}
      />

      {modalOpen ? (
        <div className="bin-modal-overlay" role="presentation">
          <div ref={modalRef} className="bin-modal" role="dialog" aria-modal="true">
            <div className="bin-modal-head">
              <div>
                <h2>
                  {editRow ? "Lokasyon Düzenle" : "Yeni Lokasyon"} — {form.level}
                </h2>
                <p>Ülke → şehir → ilçe → mahalle zinciri.</p>
              </div>
              <button type="button" className="bin-modal-close" onClick={() => setModalOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="bin-modal-body">
              {!editRow ? (
                <div className="bin-field">
                  <label>Seviye</label>
                  <select
                    value={form.level}
                    onChange={(e) => setForm((f) => ({ ...f, level: e.target.value as Level }))}
                  >
                    <option value="Ülke">Ülke</option>
                    <option value="Şehir">Şehir</option>
                    <option value="İlçe">İlçe</option>
                    <option value="Mahalle">Mahalle</option>
                  </select>
                </div>
              ) : null}

              {form.level !== "Ülke" ? (
                <div className="bin-field">
                  <label>
                    Ülke <em>*</em>
                  </label>
                  <input
                    list="loc-countries"
                    value={form.country}
                    onChange={(e) => setForm((f) => ({ ...f, country: e.target.value }))}
                  />
                  <datalist id="loc-countries">
                    {countryNames.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
              ) : (
                <div className="bin-field">
                  <label>
                    Ülke Adı <em>*</em>
                  </label>
                  <input
                    value={form.country}
                    onChange={(e) => setForm((f) => ({ ...f, country: e.target.value }))}
                    autoFocus
                  />
                </div>
              )}

              {(form.level === "Şehir" || form.level === "İlçe" || form.level === "Mahalle") && (
                <div className="bin-field">
                  <label>
                    Şehir <em>*</em>
                  </label>
                  {form.level === "Şehir" ? (
                    <input
                      value={form.city}
                      onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
                      autoFocus
                    />
                  ) : (
                    <select
                      value={form.city}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, city: e.target.value, district: "", neighborhood: "" }))
                      }
                    >
                      <option value="">Seçiniz</option>
                      {provinces
                        .map((p) => str(p, "name"))
                        .filter(Boolean)
                        .sort((a, b) => a.localeCompare(b, "tr"))
                        .map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                    </select>
                  )}
                </div>
              )}

              {(form.level === "İlçe" || form.level === "Mahalle") && (
                <div className="bin-field">
                  <label>
                    İlçe <em>*</em>
                  </label>
                  {form.level === "İlçe" ? (
                    <input
                      value={form.district}
                      onChange={(e) => setForm((f) => ({ ...f, district: e.target.value }))}
                      autoFocus
                    />
                  ) : (
                    <select
                      value={form.district}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, district: e.target.value, neighborhood: "" }))
                      }
                    >
                      <option value="">Seçiniz</option>
                      {districtOptions.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {form.level === "Mahalle" ? (
                <>
                  <div className="bin-field">
                    <label>
                      Mahalle <em>*</em>
                    </label>
                    <input
                      value={form.neighborhood}
                      onChange={(e) => setForm((f) => ({ ...f, neighborhood: e.target.value }))}
                      autoFocus
                    />
                  </div>
                  <div className="bin-field">
                    <label>Posta Kodu</label>
                    <input
                      value={form.postalCode}
                      onChange={(e) => setForm((f) => ({ ...f, postalCode: e.target.value }))}
                      maxLength={10}
                      inputMode="numeric"
                    />
                  </div>
                </>
              ) : null}

              <div className="vpos-active-row">
                <div>
                  <strong>Aktif</strong>
                  <p>Bu kayıt listelerde görünsün.</p>
                </div>
                <button
                  type="button"
                  className={`vpos-switch ${form.active ? "on" : ""}`}
                  role="switch"
                  aria-checked={form.active}
                  onClick={() => setForm((f) => ({ ...f, active: !f.active }))}
                >
                  <span />
                </button>
              </div>
              {error ? <span className="bin-modal-error">{error}</span> : null}
            </div>
            <div className="bin-modal-foot">
              <button type="button" className="primary" onClick={() => void onSave()} disabled={busy}>
                Kaydet
              </button>
              <button type="button" className="ghost" onClick={() => setModalOpen(false)}>
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteRow ? (
        <div className="bin-modal-overlay" role="presentation">
          <div ref={modalRef} className="bin-modal" role="dialog" aria-modal="true">
            <div className="bin-modal-head">
              <div>
                <h2>{deleteRow.level} silinsin mi?</h2>
                <p>
                  {[deleteRow.country, deleteRow.city, deleteRow.district, deleteRow.neighborhood]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <button type="button" className="bin-modal-close" onClick={() => setDeleteRow(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="bin-modal-foot">
              <button type="button" className="primary" onClick={() => void confirmDelete()} disabled={busy}>
                Sil
              </button>
              <button type="button" className="ghost" onClick={() => setDeleteRow(null)}>
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
