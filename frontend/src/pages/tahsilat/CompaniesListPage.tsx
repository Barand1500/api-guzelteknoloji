import gsap from "gsap";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  CalendarClock,
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { issueCompanyApiKey, type TahsilatAdminRow } from "./tahsilatApi";
import { licenseBadge } from "./companiesStore";
import { str, useTahsilatDb } from "./useTahsilatDb";
import { TahsilatDataTable, type TahsilatTableColumn } from "./widgets/TahsilatDataTable";
import "./binList.css";

type FormState = {
  name: string;
  active: boolean;
  licenseEndsAt: string;
  // Gelişmiş (isteğe bağlı) — yalnızca merkezi API üzerinden ödeme alınacaksa gerekir
  domain: string;
  domainActive: boolean;
  dbHost: string;
  dbPort: string;
  dbName: string;
  dbUser: string;
  dbPassword: string;
  dbActive: boolean;
  frontendPath: string;
};

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

const emptyForm = (): FormState => ({
  name: "",
  active: true,
  licenseEndsAt: isoDay(new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)),
  domain: "",
  domainActive: true,
  dbHost: "",
  dbPort: "3306",
  dbName: "",
  dbUser: "",
  dbPassword: "",
  dbActive: true,
  frontendPath: "",
});

function flag(v: string | number | boolean | null | undefined) {
  if (v === false || v === 0 || v === "0" || v === "false") return false;
  return true;
}

function rowToForm(row: TahsilatAdminRow): FormState {
  return {
    name: str(row, "name"),
    active: row.active !== false,
    licenseEndsAt: str(row, "licenseEndsAt").slice(0, 10),
    domain: str(row, "domain"),
    domainActive: flag(row.data.domainActive),
    dbHost: str(row, "dbHost"),
    dbPort: str(row, "dbPort") || "3306",
    dbName: str(row, "dbName"),
    dbUser: str(row, "dbUser"),
    dbPassword: str(row, "dbPassword"),
    dbActive: flag(row.data.dbActive),
    frontendPath: str(row, "frontendPath"),
  };
}

/** Bugünden (veya mevcut bitiş daha ilerideyse oradan) itibaren ay ekler */
function addMonths(currentIso: string, months: number): string {
  const today = new Date();
  const current = currentIso ? new Date(`${currentIso}T12:00:00`) : null;
  const base = current && !Number.isNaN(current.getTime()) && current > today ? current : today;
  const next = new Date(base);
  next.setMonth(next.getMonth() + months);
  return isoDay(next);
}

type Props = { token: string };

/** Firmalar — MySQL (+ firma API Key → AnyPay) */
export default function CompaniesListPage({ token }: Props) {
  const {
    rows,
    loading,
    error: dbError,
    setError: setDbError,
    saveRow,
    removeRow,
    setRows,
    reload,
    persistBulk,
  } = useTahsilatDb(token, "companies");
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [error, setError] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [pauseId, setPauseId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [keyBusyId, setKeyBusyId] = useState<string | null>(null);
  const [showDbPassword, setShowDbPassword] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);

  const editingRow = editId ? rows.find((r) => r.id === editId) : null;
  const editingApiKey = editingRow ? str(editingRow, "apiKey") : "";
  const pauseRow = pauseId ? rows.find((r) => r.id === pauseId) : null;
  const deleteRow = deleteId ? rows.find((r) => r.id === deleteId) : null;

  async function copyKey(key: string, id: string) {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      setError("Kopyalama başarısız.");
    }
  }

  async function onIssueKey(companyId: string, rotate: boolean) {
    setKeyBusyId(companyId);
    setError("");
    try {
      const data = await issueCompanyApiKey(token, companyId, rotate);
      if (data.rows) setRows(data.rows);
      else await reload();
    } catch {
      setError(rotate ? "Anahtar yenilenemedi." : "Anahtar oluşturulamadı.");
    } finally {
      setKeyBusyId(null);
    }
  }

  const anyModal = modalOpen || Boolean(deleteId) || Boolean(pauseId);

  useEffect(() => {
    if (!anyModal) return;
    if (modalRef.current) {
      gsap.fromTo(
        modalRef.current,
        { autoAlpha: 0, y: 14, scale: 0.98 },
        { autoAlpha: 1, y: 0, scale: 1, duration: 0.26, ease: "power2.out" },
      );
    }
  }, [anyModal, modalOpen, deleteId, pauseId]);

  useEffect(() => {
    if (!anyModal) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModalOpen(false);
        setDeleteId(null);
        setPauseId(null);
        setEditId(null);
        setError("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anyModal]);

  const tableRows = useMemo(
    () => rows.slice().sort((a, b) => str(a, "name").localeCompare(str(b, "name"), "tr")),
    [rows],
  );

  function openCreate() {
    setEditId(null);
    setForm(emptyForm());
    setShowDbPassword(false);
    setAdvancedOpen(false);
    setError("");
    setModalOpen(true);
  }

  function openEdit(row: TahsilatAdminRow) {
    const next = rowToForm(row);
    setEditId(row.id);
    setForm(next);
    setShowDbPassword(false);
    // Daha önce bağlantı bilgisi girilmişse gelişmiş bölüm açık gelsin
    setAdvancedOpen(Boolean(next.domain || next.dbHost || next.dbName || next.dbUser));
    setError("");
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditId(null);
    setError("");
  }

  async function onSave() {
    const name = form.name.trim();
    const domain = form.domain.trim().toLocaleLowerCase("tr-TR");
    if (!name) {
      setError("Firma adı gerekli.");
      return;
    }
    const dup = rows.some(
      (r) =>
        r.id !== editId &&
        (str(r, "name").toLocaleLowerCase("tr-TR") === name.toLocaleLowerCase("tr-TR") ||
          (domain && str(r, "domain").toLocaleLowerCase("tr-TR") === domain)),
    );
    if (dup) {
      setError("Bu firma adı veya domain zaten var.");
      return;
    }
    // Gelişmiş bölüm kısmen doldurulmuşsa eksik bırakılmasın
    const anyDb = [form.dbHost, form.dbName, form.dbUser].some((v) => v.trim());
    if (anyDb && (!form.dbHost.trim() || !form.dbName.trim() || !form.dbUser.trim() || !form.dbPort.trim())) {
      setError("Veritabanı bilgilerini ya tamamen doldurun ya da boş bırakın.");
      setAdvancedOpen(true);
      return;
    }
    if (anyDb && !editId && !form.dbPassword.trim()) {
      setError("Veritabanı şifresi gerekli.");
      setAdvancedOpen(true);
      return;
    }
    let dbPassword = form.dbPassword;
    if (editId && !form.dbPassword.trim()) {
      dbPassword = str(rows.find((r) => r.id === editId)!, "dbPassword");
    }
    const licenseEndsAt = form.licenseEndsAt
      ? new Date(`${form.licenseEndsAt}T23:59:59`).toISOString()
      : "";
    setBusy(true);
    try {
      await saveRow({
        id: editId || `new-${Date.now()}`,
        active: editId ? form.active : true,
        data: {
          name,
          domain,
          domainActive: form.domainActive ? "1" : "0",
          dbHost: form.dbHost.trim(),
          dbPort: form.dbPort.trim(),
          dbName: form.dbName.trim(),
          dbUser: form.dbUser.trim(),
          dbPassword,
          dbActive: form.dbActive ? "1" : "0",
          frontendPath: form.frontendPath.trim(),
          licenseEndsAt,
        },
      });
      closeModal();
      setDbError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kayıt veritabanına yazılamadı.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmPause() {
    if (!pauseRow) return;
    setBusy(true);
    try {
      // Yalnızca durum değişir (veri alanlarına dokunulmaz)
      await saveRow({ id: pauseRow.id, active: pauseRow.active === false, data: {} });
      setPauseId(null);
      setDbError("");
    } catch (err) {
      setDbError(err instanceof Error ? err.message : "Durum değiştirilemedi.");
      setPauseId(null);
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleteId) return;
    setBusy(true);
    try {
      await removeRow(deleteId);
      setDeleteId(null);
    } catch (err) {
      setDbError(err instanceof Error ? err.message : "Silme başarısız.");
      setDeleteId(null);
    } finally {
      setBusy(false);
    }
  }

  const tableColumns: TahsilatTableColumn<TahsilatAdminRow>[] = [
    { id: "name", label: "Firma Adı", accessor: (r) => str(r, "name") },
    {
      id: "apiKey",
      label: "API Key",
      filterable: false,
      accessor: (r) => str(r, "apiKey"),
      render: (row) => {
        const apiKey = str(row, "apiKey");
        if (apiKey) {
          return (
            <div className="firm-key-cell">
              <code className="firm-key-code" title={apiKey}>
                {apiKey.slice(0, 12)}…
              </code>
              <button
                type="button"
                className="bin-icon-btn"
                title="Kopyala"
                aria-label="API Key kopyala"
                onClick={() => void copyKey(apiKey, row.id)}
              >
                {copiedId === row.id ? <Check size={15} /> : <Copy size={15} />}
              </button>
            </div>
          );
        }
        return (
          <button
            type="button"
            className="firm-key-create"
            disabled={keyBusyId === row.id}
            onClick={() => void onIssueKey(row.id, true)}
          >
            <KeyRound size={14} />
            Anahtar oluştur
          </button>
        );
      },
    },
    {
      id: "license",
      label: "Lisans",
      accessor: (r) => (r.active === false ? "Durduruldu" : licenseBadge(str(r, "licenseEndsAt")).label),
      render: (row) => {
        if (row.active === false) return <span className="firm-lic tone-none">Durduruldu</span>;
        const lic = licenseBadge(str(row, "licenseEndsAt"));
        return <span className={`firm-lic tone-${lic.tone}`}>{lic.label}</span>;
      },
    },
    {
      id: "status",
      label: "Durum",
      accessor: (r) => (r.active !== false ? "Aktif" : "Durduruldu"),
      render: (row) => (
        <span className={`vpos-status ${row.active !== false ? "on" : "off"}`}>
          {row.active !== false ? <Check size={14} strokeWidth={2.4} /> : <Pause size={13} strokeWidth={2.4} />}
          {row.active !== false ? "Aktif" : "Durduruldu"}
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
      render: (row) => {
        const running = row.active !== false;
        return (
          <div className="bin-actions">
            <button
              type="button"
              className={`bin-icon-btn ${running ? "warn" : "success"}`}
              title={running ? "Durdur — lisans ve veri akışı durur" : "Başlat"}
              aria-label={running ? "Firmayı durdur" : "Firmayı başlat"}
              onClick={() => setPauseId(row.id)}
            >
              {running ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <button
              type="button"
              className="bin-icon-btn"
              title="Düzenle"
              aria-label="Düzenle"
              onClick={() => openEdit(row)}
            >
              <Pencil size={16} />
            </button>
            <button
              type="button"
              className="bin-icon-btn danger"
              title="Sil"
              aria-label="Sil"
              onClick={() => setDeleteId(row.id)}
            >
              <Trash2 size={16} />
            </button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="bin-page">
      <div className="bin-page-head">
        <div className="bin-page-head-copy">
          <h1>
            <Building2
              size={26}
              strokeWidth={2}
              style={{ display: "inline", marginRight: 10, verticalAlign: -4 }}
            />
            Firmalar
          </h1>
        </div>
        <button type="button" className="bin-add" onClick={openCreate} disabled={loading}>
          <Plus size={18} />
          Yeni Firma
        </button>
      </div>

      <p className="bin-hint">
        AnyPay → API Ayarları → «Güzel Teknoloji merkezi API» alanına aşağıdaki <strong>API Key</strong>’i
        kopyalayın. Yol: <code>https://api.guzelteknoloji.com/v1/tahsilat</code>. Firma{" "}
        <strong>durdurulduğunda</strong>, silindiğinde veya lisansı bittiğinde anahtar veri vermeyi bırakır.
      </p>

      {dbError ? (
        <p className="bin-hint" style={{ color: "#be123c" }} role="alert">
          {dbError}
        </p>
      ) : null}

      <TahsilatDataTable
        rows={tableRows}
        columns={tableColumns}
        getRowId={(r) => r.id}
        storageKey="tahsilat-companies-v2"
        searchPlaceholder="Firma ara…"
        loading={loading}
        emptyTitle="Henüz firma yok"
        emptyHint="Yeni Firma ile ekleyin: firma adı ve lisans bitiş tarihi yeterli, API Key otomatik üretilir."
        exportFileName="firmalar"
        excelImport={{
          title: "Firma Excel içe aktar",
          templateFileName: "firmalar-sablon.xlsx",
          columns: [
            { key: "name", label: "Firma Adı", required: true },
            { key: "licenseEndsAt", label: "Lisans Bitiş", aliases: ["lisans", "license"], required: false },
          ],
          validateRow: (cells) => {
            if (!cells.name.trim()) return "Firma adı gerekli";
            return null;
          },
          mapRow: (cells, index) => {
            const licenseRaw = cells.licenseEndsAt.trim();
            const licenseEndsAt = licenseRaw
              ? new Date(`${licenseRaw.slice(0, 10)}T23:59:59`).toISOString()
              : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
            return {
              id: `import-${Date.now()}-${index}`,
              active: true,
              data: {
                name: cells.name.trim(),
                domain: "",
                domainActive: "1",
                dbActive: "1",
                dbHost: "",
                dbPort: "3306",
                dbName: "",
                dbUser: "",
                dbPassword: "",
                frontendPath: "",
                licenseEndsAt,
              },
            };
          },
          onConfirm: async (imported) => {
            const existing = new Set(rows.map((r) => str(r, "name").toLocaleLowerCase("tr-TR")));
            const fresh = imported.filter(
              (r) => !existing.has(str(r, "name").toLocaleLowerCase("tr-TR")),
            );
            if (!fresh.length) {
              throw new Error("İçe aktarılacak yeni firma yok (firma adları zaten kayıtlı).");
            }
            await persistBulk(fresh);
            setDbError("");
          },
        }}
      />

      {modalOpen ? (
        <div className="bin-modal-overlay" role="presentation">
          <div ref={modalRef} className="bin-modal firm-modal" role="dialog" aria-modal="true">
            <div className="bin-modal-head firm-modal-head">
              <div className="firm-modal-title">
                <span className="firm-modal-badge">
                  <Building2 size={22} />
                </span>
                <div>
                  <h2>{editId ? "Firmayı Düzenle" : "Yeni Firma"}</h2>
                  <p>
                    {editId
                      ? "Firma adı, lisans süresi ve durumunu yönetin."
                      : "Firma adı ve lisans süresi yeterli. API Key kaydedince otomatik üretilir."}
                  </p>
                </div>
              </div>
              <button type="button" className="bin-modal-close" onClick={closeModal} aria-label="Kapat">
                <X size={18} />
              </button>
            </div>

            <div className="bin-modal-body firm-modal-body">
              <section className="firm-section">
                <div className="bin-field">
                  <label>
                    Firma Adı <em>*</em>
                  </label>
                  <input
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Örn. Güzel Teknoloji"
                    autoFocus
                  />
                </div>
                <div className="bin-field">
                  <label>
                    <CalendarClock size={14} style={{ display: "inline", marginRight: 6, verticalAlign: -2 }} />
                    Lisans Bitiş
                  </label>
                  <input
                    type="date"
                    value={form.licenseEndsAt}
                    onChange={(e) => setForm((f) => ({ ...f, licenseEndsAt: e.target.value }))}
                  />
                  <div className="firm-chips">
                    {[
                      { label: "+1 ay", months: 1 },
                      { label: "+3 ay", months: 3 },
                      { label: "+6 ay", months: 6 },
                      { label: "+1 yıl", months: 12 },
                    ].map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        className="firm-chip"
                        onClick={() =>
                          setForm((f) => ({ ...f, licenseEndsAt: addMonths(f.licenseEndsAt, chip.months) }))
                        }
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                </div>
              </section>

              {editId ? (
                <section className="firm-section">
                  <div className="vpos-active-row">
                    <div>
                      <strong>{form.active ? "Firma çalışıyor" : "Firma durduruldu"}</strong>
                      <p>
                        {form.active
                          ? "Kapatırsanız lisans durur ve API anahtarı veri vermeyi bırakır."
                          : "Açtığınızda lisans devam eder ve veri akışı yeniden başlar."}
                      </p>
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
                </section>
              ) : null}

              {editId ? (
                <section className="firm-section">
                  <header>
                    <span className="firm-section-icon">
                      <KeyRound size={18} />
                    </span>
                    <h3>Merkezi API Key</h3>
                  </header>
                  <p className="bank-logo-hint" style={{ marginBottom: 10 }}>
                    Bu anahtarı AnyPay → API Ayarları → Güzel Teknoloji merkezi API alanına yapıştırın.
                  </p>
                  {editingApiKey ? (
                    <div className="firm-key-box">
                      <code>{editingApiKey}</code>
                      <div className="firm-key-actions">
                        <button
                          type="button"
                          className="bin-icon-btn"
                          title="Kopyala"
                          onClick={() => void copyKey(editingApiKey, editId)}
                        >
                          {copiedId === editId ? <Check size={16} /> : <Copy size={16} />}
                        </button>
                        <button
                          type="button"
                          className="bin-icon-btn"
                          title="Yenile"
                          disabled={keyBusyId === editId}
                          onClick={() => void onIssueKey(editId, true)}
                        >
                          <RefreshCw size={16} />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="firm-key-create"
                      disabled={keyBusyId === editId}
                      onClick={() => void onIssueKey(editId, true)}
                    >
                      <KeyRound size={14} />
                      API Key oluştur
                    </button>
                  )}
                </section>
              ) : null}

              <section className="firm-advanced">
                <button
                  type="button"
                  className="firm-advanced-toggle"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((v) => !v)}
                >
                  <span>
                    <strong>Gelişmiş — merkezi ödeme bağlantısı</strong>
                    <small>İsteğe bağlı. Yalnızca ödemeler merkezi API üzerinden alınacaksa gerekir.</small>
                  </span>
                  <ChevronDown size={18} className={advancedOpen ? "open" : ""} />
                </button>
                {advancedOpen ? (
                  <div className="firm-advanced-body">
                    <div className="bin-field">
                      <label>Domain</label>
                      <input
                        value={form.domain}
                        onChange={(e) => setForm((f) => ({ ...f, domain: e.target.value }))}
                        placeholder="tahsilat.firma.com"
                      />
                    </div>
                    <div className="bin-field-row">
                      <div className="bin-field">
                        <label>Veritabanı Host</label>
                        <input
                          value={form.dbHost}
                          onChange={(e) => setForm((f) => ({ ...f, dbHost: e.target.value }))}
                        />
                      </div>
                      <div className="bin-field">
                        <label>Port</label>
                        <input
                          value={form.dbPort}
                          onChange={(e) => setForm((f) => ({ ...f, dbPort: e.target.value }))}
                        />
                      </div>
                    </div>
                    <div className="bin-field-row">
                      <div className="bin-field">
                        <label>Veritabanı Adı</label>
                        <input
                          value={form.dbName}
                          onChange={(e) => setForm((f) => ({ ...f, dbName: e.target.value }))}
                        />
                      </div>
                      <div className="bin-field">
                        <label>Kullanıcı Adı</label>
                        <input
                          value={form.dbUser}
                          onChange={(e) => setForm((f) => ({ ...f, dbUser: e.target.value }))}
                        />
                      </div>
                    </div>
                    <div className="bin-field">
                      <label>Şifre</label>
                      <div className="firm-password-field">
                        <input
                          type={showDbPassword ? "text" : "password"}
                          value={form.dbPassword}
                          onChange={(e) => setForm((f) => ({ ...f, dbPassword: e.target.value }))}
                          placeholder={editId ? "Değiştirmek için yazın" : "••••••••"}
                          autoComplete="new-password"
                        />
                        <button
                          type="button"
                          className="firm-password-toggle"
                          aria-label={showDbPassword ? "Şifreyi gizle" : "Şifreyi göster"}
                          title={showDbPassword ? "Şifreyi gizle" : "Şifreyi göster"}
                          aria-pressed={showDbPassword}
                          onClick={() => setShowDbPassword((visible) => !visible)}
                        >
                          {showDbPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                        </button>
                      </div>
                    </div>
                    <div className="bin-field">
                      <label>Frontend Dizin Yolu</label>
                      <input
                        value={form.frontendPath}
                        onChange={(e) => setForm((f) => ({ ...f, frontendPath: e.target.value }))}
                      />
                    </div>
                  </div>
                ) : null}
              </section>

              {error ? <span className="bin-modal-error">{error}</span> : null}
            </div>
            <div className="bin-modal-foot">
              <button type="button" className="primary" onClick={() => void onSave()} disabled={busy}>
                {busy ? "Kaydediliyor…" : "Kaydet"}
              </button>
              <button type="button" className="ghost" onClick={closeModal}>
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {pauseRow ? (
        <div className="bin-modal-overlay" role="presentation">
          <div
            ref={modalRef}
            className="bin-modal"
            role="dialog"
            aria-modal="true"
            style={{ width: "min(440px, 100%)" }}
          >
            <div className="bin-modal-head">
              <div>
                <h2>{pauseRow.active === false ? "Firma başlatılsın mı?" : "Firma durdurulsun mu?"}</h2>
                <p>{str(pauseRow, "name")}</p>
              </div>
              <button type="button" className="bin-modal-close" onClick={() => setPauseId(null)} aria-label="Kapat">
                <X size={18} />
              </button>
            </div>
            <div className="bin-modal-body">
              <p className="bank-logo-hint">
                {pauseRow.active === false
                  ? "Lisans kaldığı yerden devam eder ve firmanın API anahtarı yeniden veri vermeye başlar."
                  : "Lisans durur ve firmanın API anahtarı veri vermeyi bırakır; AnyPay tarafında merkezi veriler gelmez. İstediğiniz zaman yeniden başlatabilirsiniz."}
              </p>
            </div>
            <div className="bin-modal-foot">
              <button type="button" className="primary" onClick={() => void confirmPause()} disabled={busy}>
                {pauseRow.active === false ? "Başlat" : "Durdur"}
              </button>
              <button type="button" className="ghost" onClick={() => setPauseId(null)}>
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteRow ? (
        <div className="bin-modal-overlay" role="presentation">
          <div
            ref={modalRef}
            className="bin-modal"
            role="dialog"
            aria-modal="true"
            style={{ width: "min(440px, 100%)" }}
          >
            <div className="bin-modal-head">
              <div>
                <h2>Firma silinsin mi?</h2>
                <p>{str(deleteRow, "name")}</p>
              </div>
              <button type="button" className="bin-modal-close" onClick={() => setDeleteId(null)} aria-label="Kapat">
                <X size={18} />
              </button>
            </div>
            <div className="bin-modal-body">
              <p className="bank-logo-hint">
                Firma kaydı silinir ve API anahtarı kapatılır; bu anahtarla artık veri alınamaz. Geçici olarak
                kapatmak istiyorsanız silmek yerine <strong>Durdur</strong>’u kullanın.
              </p>
            </div>
            <div className="bin-modal-foot">
              <button type="button" className="primary" onClick={() => void confirmDelete()} disabled={busy}>
                Sil
              </button>
              <button type="button" className="ghost" onClick={() => setDeleteId(null)}>
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
