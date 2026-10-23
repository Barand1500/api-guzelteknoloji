import gsap from "gsap";
import { useEffect, useRef, useState } from "react";
import { Check, CreditCard, Pencil, Plus, Trash2, X } from "lucide-react";
import { fetchTahsilatResource, type TahsilatAdminRow } from "./tahsilatApi";
import { str, useTahsilatDb } from "./useTahsilatDb";
import { TahsilatDataTable, type TahsilatTableColumn } from "./widgets/TahsilatDataTable";
import "./binList.css";

type FormState = {
  name: string;
  bank: string;
  bankCode: string;
  gateway3dsUrl: string;
  apiUrl: string;
  xmlUrl: string;
  securityTypes: string;
  active: boolean;
};

const emptyForm: FormState = {
  name: "",
  bank: "",
  bankCode: "",
  gateway3dsUrl: "",
  apiUrl: "",
  xmlUrl: "",
  securityTypes: "",
  active: true,
};

type Props = { token: string };

/** Sanal Pos Tanımları — MySQL (Bankalar.code + 3DS/API/XML) */
export default function VirtualPosListPage({ token }: Props) {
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
  } = useTahsilatDb(token, "virtual-pos");
  const [bankOptions, setBankOptions] = useState<Array<{ name: string; code: string }>>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [error, setError] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetchTahsilatResource(token, "banks")
      .then((data) => {
        if (cancelled) return;
        const list = (data.rows || [])
          .filter((r) => r.active !== false)
          .map((r) => ({ name: str(r, "name"), code: str(r, "code") }))
          .filter((b) => b.name)
          .sort((a, b) => a.name.localeCompare(b.name, "tr"));
        setBankOptions(list);
      })
      .catch(() => {
        if (!cancelled) setBankOptions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [token, modalOpen]);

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
    const bank = str(row, "bank");
    const bankCode =
      str(row, "bankCode") || bankOptions.find((b) => b.name === bank)?.code || "";
    setForm({
      name: str(row, "name"),
      bank,
      bankCode,
      gateway3dsUrl: str(row, "gateway3dsUrl"),
      apiUrl: str(row, "apiUrl"),
      xmlUrl: str(row, "xmlUrl"),
      securityTypes: str(row, "securityTypes"),
      active: row.active !== false,
    });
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
    const bank = form.bank.trim();
    if (!bank) {
      setError("Banka seçin.");
      return;
    }
    if (!name) {
      setError("Sanal pos adı gerekli.");
      return;
    }
    const bankHit = bankOptions.find((b) => b.name === bank);
    if (!bankHit) {
      setError("Banka, Bankalar listesinden seçilmeli.");
      return;
    }
    if (!bankHit.code.trim()) {
      setError("Seçilen bankanın Banka Kodu yok. Önce Bankalar’dan kod tanımlayın.");
      return;
    }
    setBusy(true);
    try {
      await saveRow({
        id: editId || `new-${Date.now()}`,
        active: form.active,
        data: {
          name,
          bank: bankHit.name,
          bankCode: bankHit.code.trim(),
          gateway3dsUrl: form.gateway3dsUrl.trim(),
          apiUrl: form.apiUrl.trim(),
          xmlUrl: form.xmlUrl.trim(),
          securityTypes: form.securityTypes.trim(),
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

  const tableColumns: TahsilatTableColumn<TahsilatAdminRow>[] = [
    { id: "name", label: "Sanal Pos", accessor: (r) => str(r, "name") },
    { id: "bank", label: "Banka", accessor: (r) => str(r, "bank") },
    {
      id: "bankCode",
      label: "Banka Kodu",
      mono: true,
      accessor: (r) => str(r, "bankCode") || "—",
    },
    {
      id: "gateway3dsUrl",
      label: "3DS URL",
      accessor: (r) => str(r, "gateway3dsUrl") || "—",
    },
    {
      id: "status",
      label: "Durum",
      accessor: (r) => (r.active !== false ? "Aktif" : "Pasif"),
      render: (row) => (
        <span className={`vpos-status ${row.active !== false ? "on" : "off"}`}>
          {row.active !== false ? <Check size={14} strokeWidth={2.4} /> : null}
          {row.active !== false ? "Aktif" : "Pasif"}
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
          <button type="button" className="bin-icon-btn danger" onClick={() => setDeleteId(row.id)}>
            <Trash2 size={16} />
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="bin-page">
      <div className="bin-page-head">
        <div className="bin-page-head-copy">
          <h1>
            <CreditCard
              size={26}
              strokeWidth={2}
              style={{ display: "inline", marginRight: 10, verticalAlign: -4 }}
            />
            Sanal Pos Tanımları
          </h1>
        </div>
        <button type="button" className="bin-add" onClick={openCreate} disabled={loading || saving}>
          <Plus size={18} />
          Yeni Sanal Pos
        </button>
      </div>

      <p className="bin-hint">
        Banka kodu Bankalar listesine bağlıdır. 3DS / API / XML ve güvenlik tipleri bu ekranda
        tanımlanır; merkezi ödeme buradan okur.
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
        storageKey="tahsilat-virtual-pos"
        searchPlaceholder="Sanal pos veya banka ara…"
        loading={loading}
        loadingMore={loadingMore}
        totalCount={total}
        emptyTitle="Henüz sanal pos yok"
        emptyHint="İlk sanal pos kaydını ekleyin veya Excel'den içe aktarın."
        exportFileName="sanal-poslar"
        excelImport={{
          title: "Sanal pos Excel içe aktar",
          templateFileName: "sanal-poslar-sablon.xlsx",
          columns: [
            { key: "name", label: "Sanal Pos", aliases: ["ad"], required: true },
            { key: "bank", label: "Banka", aliases: ["banka adı"], required: true },
            { key: "bankCode", label: "Banka Kodu", aliases: ["kod"], required: false },
            { key: "gateway3dsUrl", label: "3DS Gateway URL", aliases: ["3ds"] },
            { key: "apiUrl", label: "API URL" },
            { key: "xmlUrl", label: "XML Servis URL", aliases: ["xml"] },
            { key: "securityTypes", label: "Güvenlik Tipleri", aliases: ["güvenlik"] },
          ],
          validateRow: (cells) => {
            if (!cells.name.trim()) return "Sanal pos adı gerekli";
            if (!cells.bank.trim()) return "Banka gerekli";
            return null;
          },
          mapRow: (cells, index) => {
            const bank = cells.bank.trim();
            const bankCode =
              cells.bankCode.trim() ||
              bankOptions.find((b) => b.name === bank)?.code.trim() ||
              "";
            return {
              id: `import-${Date.now()}-${index}`,
              active: true,
              data: {
                name: cells.name.trim(),
                bank,
                bankCode,
                gateway3dsUrl: cells.gateway3dsUrl.trim(),
                apiUrl: cells.apiUrl.trim(),
                xmlUrl: cells.xmlUrl.trim(),
                securityTypes: cells.securityTypes.trim(),
              },
            };
          },
          onConfirm: async (imported) => {
            const existing = new Set(
              rows.map((r) => `${str(r, "name")}|${str(r, "bank")}`.toLocaleLowerCase("tr-TR")),
            );
            const fresh = imported.filter(
              (r) =>
                !existing.has(`${str(r, "name")}|${str(r, "bank")}`.toLocaleLowerCase("tr-TR")),
            );
            if (!fresh.length) {
              throw new Error("İçe aktarılacak yeni kayıt yok (hepsi zaten kayıtlı).");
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
            style={{ width: "min(560px, 100%)" }}
          >
            <div className="bin-modal-head">
              <div>
                <h2>{editId ? "Sanal Pos Düzenle" : "Yeni Sanal Pos"}</h2>
                <p>Banka seçimi ve ödeme URL’leri.</p>
              </div>
              <button type="button" className="bin-modal-close" onClick={closeModal}>
                <X size={18} />
              </button>
            </div>
            <div className="bin-modal-body">
              <div className="bin-field">
                <label>
                  Banka <em>*</em>
                </label>
                <select
                  value={form.bank}
                  onChange={(e) => {
                    const name = e.target.value;
                    const hit = bankOptions.find((b) => b.name === name);
                    setForm((f) => ({
                      ...f,
                      bank: name,
                      bankCode: hit?.code || "",
                    }));
                  }}
                >
                  <option value="">Seçiniz</option>
                  {bankOptions.map((b) => (
                    <option key={`${b.code}|${b.name}`} value={b.name}>
                      {b.code ? `${b.name} (${b.code})` : b.name}
                    </option>
                  ))}
                </select>
                {form.bank ? (
                  <small className="bank-logo-hint">
                    Banka kodu: {form.bankCode.trim() || "— (Bankalar’da tanımlayın)"}
                  </small>
                ) : null}
              </div>
              <div className="bin-field">
                <label>
                  Ad <em>*</em>
                </label>
                <input
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  autoFocus
                />
              </div>
              <div className="bin-field">
                <label htmlFor="vpos-3ds">3DS Gateway URL</label>
                <input
                  id="vpos-3ds"
                  value={form.gateway3dsUrl}
                  onChange={(e) => setForm((f) => ({ ...f, gateway3dsUrl: e.target.value }))}
                  placeholder="3DS Gateway URL"
                />
              </div>
              <div className="bin-field">
                <label htmlFor="vpos-api">API URL</label>
                <input
                  id="vpos-api"
                  value={form.apiUrl}
                  onChange={(e) => setForm((f) => ({ ...f, apiUrl: e.target.value }))}
                  placeholder="API URL"
                />
              </div>
              <div className="bin-field">
                <label htmlFor="vpos-xml">XML Servis URL</label>
                <input
                  id="vpos-xml"
                  value={form.xmlUrl}
                  onChange={(e) => setForm((f) => ({ ...f, xmlUrl: e.target.value }))}
                  placeholder="XML Servis URL"
                />
              </div>
              <div className="bin-field">
                <label htmlFor="vpos-sectypes">Güvenlik Tipleri</label>
                <input
                  id="vpos-sectypes"
                  value={form.securityTypes}
                  onChange={(e) => setForm((f) => ({ ...f, securityTypes: e.target.value }))}
                  placeholder="Örn: NonSecure,3DPay,3DModel,3DHost"
                />
                <small>Tipleri virgül (,) ile ayırın. Boşsa firmadaki banka kaydı kullanılır.</small>
              </div>
              <div className="vpos-active-row">
                <div>
                  <strong>Aktif</strong>
                  <p>Bu sanal pos aktif olarak kullanılsın.</p>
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
              <button type="button" className="ghost" onClick={closeModal}>
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteId ? (
        <div className="bin-modal-overlay" role="presentation">
          <div ref={modalRef} className="bin-modal" role="dialog" aria-modal="true">
            <div className="bin-modal-head">
              <div>
                <h2>Sanal pos silinsin mi?</h2>
                <p>Bu işlem geri alınamaz.</p>
              </div>
              <button type="button" className="bin-modal-close" onClick={() => setDeleteId(null)}>
                <X size={18} />
              </button>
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
