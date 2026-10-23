import gsap from "gsap";
import { useEffect, useMemo, useRef, useState } from "react";
import { Building2, ImagePlus, Pencil, Plus, Trash2, X } from "lucide-react";
import type { TahsilatAdminRow } from "./tahsilatApi";
import { str, useTahsilatDb } from "./useTahsilatDb";
import { TahsilatDataTable, type TahsilatTableColumn } from "./widgets/TahsilatDataTable";
import "./binList.css";

type FormState = {
  name: string;
  shortName: string;
  code: string;
  logoDataUrl: string;
};

const emptyForm: FormState = {
  name: "",
  shortName: "",
  code: "",
  logoDataUrl: "",
};

const MAX_LOGO_BYTES = 3 * 1024 * 1024;

type Props = { token: string };

/** Bankalar — MySQL; BIN seçimi + AnyPay /v1/tahsilat/banks */
export default function BanksListPage({ token }: Props) {
  const {
    rows,
    loading,
    loadingMore,
    total,
    saving,
    error: dbError,
    setError: setDbError,
    saveRow,
    removeRow,
    persistBulk,
  } = useTahsilatDb(token, "banks");
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [error, setError] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!modalOpen && !deleteId) return;
    if (modalRef.current) {
      gsap.fromTo(
        modalRef.current,
        { autoAlpha: 0, y: 14, scale: 0.98 },
        { autoAlpha: 1, y: 0, scale: 1, duration: 0.26, ease: "power2.out" },
      );
    }
  }, [modalOpen, deleteId]);

  useEffect(() => {
    if (!modalOpen && !deleteId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setModalOpen(false);
        setDeleteId(null);
        setEditId(null);
        setError("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modalOpen, deleteId]);

  function openCreate() {
    setEditId(null);
    setForm(emptyForm);
    setError("");
    setModalOpen(true);
  }

  function openEdit(row: TahsilatAdminRow) {
    setEditId(row.id);
    setForm({
      name: str(row, "name"),
      shortName: str(row, "shortName"),
      code: str(row, "code"),
      logoDataUrl: str(row, "logo"),
    });
    setError("");
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditId(null);
    setError("");
  }

  function onLogoFile(file: File | null) {
    if (!file) return;
    const okType =
      file.type === "image/png" ||
      file.type === "image/jpeg" ||
      file.type === "image/svg+xml" ||
      /\.(png|jpe?g|svg)$/i.test(file.name);
    if (!okType) {
      setError("Logo PNG, JPG veya SVG olmalı.");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError("Logo en fazla 3 MB olabilir.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setForm((f) => ({ ...f, logoDataUrl: String(reader.result || "") }));
      setError("");
    };
    reader.onerror = () => setError("Logo okunamadı.");
    reader.readAsDataURL(file);
  }

  /** Yazılan kod başka bankada varsa o bankanın adı (canlı uyarı) */
  const codeTakenBy = useMemo(() => {
    const code = form.code.trim();
    if (!code || !modalOpen) return null;
    const hit = rows.find(
      (r) => r.id !== editId && str(r, "code").trim() !== "" && str(r, "code").trim() === code,
    );
    if (!hit) return null;
    return str(hit, "name") || str(hit, "shortName") || "başka bir banka";
  }, [form.code, rows, editId, modalOpen]);

  async function save() {
    const name = form.name.trim();
    const code = form.code.trim();
    if (!name) {
      setError("Banka adı gerekli.");
      return;
    }
    if (!code) {
      setError("Banka kodu gerekli (BIN / Sanal POS bağlantısı).");
      return;
    }
    const dup = rows.some(
      (r) =>
        r.id !== editId &&
        str(r, "name").toLocaleLowerCase("tr-TR") === name.toLocaleLowerCase("tr-TR"),
    );
    if (dup) {
      setError("Bu banka adı zaten var.");
      return;
    }
    if (codeTakenBy) {
      setError(`Bu banka kodu zaten ${codeTakenBy} için kullanılıyor.`);
      return;
    }
    const nextRow: TahsilatAdminRow = {
      id: editId || `new-${Date.now()}`,
      active: true,
      data: {
        name,
        shortName: form.shortName.trim(),
        code,
        logo: form.logoDataUrl,
      },
    };
    setBusy(true);
    try {
      await saveRow(nextRow);
      closeModal();
      setDbError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kayıt veritabanına yazılamadı.");
    } finally {
      setBusy(false);
    }
  }

  const tableColumns: TahsilatTableColumn<TahsilatAdminRow>[] = [
    {
      id: "logo",
      label: "Logo",
      filterable: false,
      accessor: () => "",
      render: (row) => (
        <span className="bank-logo-cell">
          {str(row, "logo") ? (
            <img src={str(row, "logo")} alt="" />
          ) : (
            <Building2 size={18} strokeWidth={1.7} />
          )}
        </span>
      ),
    },
    { id: "name", label: "Banka Adı", accessor: (r) => str(r, "name") },
    { id: "code", label: "Banka Kodu", mono: true, accessor: (r) => str(r, "code") || "—" },
    { id: "shortName", label: "Kısa Ad", accessor: (r) => str(r, "shortName") || "—" },
    {
      id: "actions",
      label: "İşlemler",
      hideable: false,
      filterable: false,
      align: "right",
      accessor: () => "",
      render: (row) => (
        <div className="bin-actions">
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
      ),
    },
  ];

  async function confirmDelete() {
    if (!deleteId) return;
    setBusy(true);
    try {
      await removeRow(deleteId);
      setDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Silme başarısız.");
    } finally {
      setBusy(false);
    }
  }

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
            Bankalar
          </h1>
        </div>
        <button type="button" className="bin-add" onClick={openCreate} disabled={loading || saving}>
          <Plus size={18} />
          Yeni Banka
        </button>
      </div>

      <p className="bin-hint">
        MySQL — AnyPay <code>/v1/tahsilat/banks</code>. Banka kodu BIN Listesi ve Sanal Pos
        Tanımları ile bağlıdır; kod değişince bağlı kayıtlar güncellenir.
        3DS / API / XML adresleri Sanal Pos Tanımları ekranındadır.
      </p>

      {dbError ? (
        <p className="bin-hint" style={{ color: "#be123c" }} role="alert">
          {dbError}
        </p>
      ) : null}

      <TahsilatDataTable
        rows={rows}
        columns={tableColumns}
        getRowId={(r) => r.id}
        storageKey="tahsilat-banks"
        searchPlaceholder="Banka adı veya kısa ad ara…"
        loading={loading}
        loadingMore={loadingMore}
        totalCount={total}
        emptyTitle="Henüz banka yok"
        emptyHint="İlk bankayı ekleyin veya Excel'den içe aktarın."
        exportFileName="bankalar"
        excelImport={{
          title: "Banka Excel içe aktar",
          templateFileName: "bankalar-sablon.xlsx",
          columns: [
            { key: "name", label: "Banka Adı", aliases: ["banka", "ad"], required: true },
            { key: "code", label: "Banka Kodu", aliases: ["kod", "bankcode"], required: true, sample: "62" },
            { key: "shortName", label: "Kısa Ad", aliases: ["kısa ad"] },
          ],
          validateRow: (cells) => {
            if (!cells.name.trim()) return "Banka adı gerekli";
            if (!cells.code.trim()) return "Banka kodu gerekli";
            return null;
          },
          mapRow: (cells, index) => ({
            id: `import-${Date.now()}-${index}`,
            active: true,
            data: {
              name: cells.name.trim(),
              code: cells.code.trim(),
              shortName: cells.shortName.trim(),
              logo: "",
            },
          }),
          onConfirm: async (imported) => {
            const existing = new Set(rows.map((r) => str(r, "name").toLocaleLowerCase("tr-TR")));
            const fresh = imported.filter(
              (r) => !existing.has(str(r, "name").toLocaleLowerCase("tr-TR")),
            );
            if (!fresh.length) {
              throw new Error("İçe aktarılacak yeni banka yok (hepsi zaten kayıtlı).");
            }
            await persistBulk(fresh);
            setDbError("");
          },
        }}
      />

      {modalOpen ? (
        <div className="bin-modal-overlay" role="presentation">
          <div
            ref={modalRef}
            className="bin-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bank-modal-title"
            style={{ width: "min(560px, 100%)" }}
          >
            <div className="bin-modal-head">
              <div>
                <h2 id="bank-modal-title">{editId ? "Banka Düzenle" : "Yeni Banka"}</h2>
                <p>Banka bilgilerini girin.</p>
              </div>
              <button type="button" className="bin-modal-close" onClick={closeModal} aria-label="Kapat">
                <X size={18} />
              </button>
            </div>
            <div className="bin-modal-body">
              <div className="bin-field-row">
                <div className="bin-field">
                  <label htmlFor="bank-name">
                    Banka Adı <em>*</em>
                  </label>
                  <input
                    id="bank-name"
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="Banka Adı"
                    autoFocus
                  />
                </div>
                <div className="bin-field">
                  <label htmlFor="bank-code">
                    Banka Kodu <em>*</em>
                  </label>
                  <input
                    id="bank-code"
                    value={form.code}
                    onChange={(e) => {
                      setForm((f) => ({ ...f, code: e.target.value }));
                      if (error) setError("");
                    }}
                    placeholder="Örn. 62"
                    aria-invalid={Boolean(codeTakenBy)}
                  />
                  {codeTakenBy ? (
                    <small className="bank-code-warn" role="status">
                      Bu kod zaten {codeTakenBy} için kullanılıyor.
                    </small>
                  ) : null}
                </div>
              </div>
              <div className="bin-field">
                <label htmlFor="bank-short">Kısa Ad</label>
                <input
                  id="bank-short"
                  value={form.shortName}
                  onChange={(e) => setForm((f) => ({ ...f, shortName: e.target.value }))}
                  placeholder="Kısa Ad"
                />
              </div>

              <div className="bin-field">
                <label>Logo</label>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml,.png,.jpg,.jpeg,.svg"
                  hidden
                  onChange={(e) => onLogoFile(e.target.files?.[0] || null)}
                />
                <button
                  type="button"
                  className="bank-logo-drop"
                  onClick={() => fileRef.current?.click()}
                >
                  {form.logoDataUrl ? (
                    <img src={form.logoDataUrl} alt="Logo önizleme" />
                  ) : (
                    <>
                      <ImagePlus size={22} />
                      <span>Görsel seçmek için tıklayın</span>
                    </>
                  )}
                </button>
                <small className="bank-logo-hint">PNG, JPG, SVG — max 3 MB</small>
                {form.logoDataUrl ? (
                  <button
                    type="button"
                    className="bank-logo-clear"
                    onClick={() => setForm((f) => ({ ...f, logoDataUrl: "" }))}
                  >
                    Logoyu kaldır
                  </button>
                ) : null}
              </div>

              {error ? (
                <span className="bin-modal-error" role="alert">
                  {error}
                </span>
              ) : null}
            </div>
            <div className="bin-modal-foot">
              <button type="button" className="primary" onClick={() => void save()} disabled={busy}>
                {busy ? "Kaydediliyor…" : "Kaydet"}
              </button>
              <button type="button" className="ghost" onClick={closeModal}>
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteId ? (
        <div className="bin-modal-overlay" role="presentation">
          <div
            ref={modalRef}
            className="bin-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bank-del-title"
            style={{ width: "min(400px, 100%)" }}
          >
            <div className="bin-modal-head">
              <div>
                <h2 id="bank-del-title">Banka silinsin mi?</h2>
                <p>Bu kayıt listeden kaldırılacak. BIN kayıtları silinmez.</p>
              </div>
              <button
                type="button"
                className="bin-modal-close"
                onClick={() => setDeleteId(null)}
                aria-label="Kapat"
              >
                <X size={18} />
              </button>
            </div>
            <div className="bin-modal-foot">
              <button
                type="button"
                className="primary"
                onClick={() => void confirmDelete()}
                disabled={busy}
              >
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
