import { useEffect, useState, type FormEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { request } from "../../shared/api";
import {
  daysLeft,
  formatDateTime,
  formatLicenseDate,
  productPackageLabel,
  type LicenseAdminInfo,
} from "../../shared/license/licenseTypes";
import "../../shared/license/license.css";

type Toast = { kind: "ok" | "err"; text: string } | null;

function remainingLabel(info: LicenseAdminInfo): string {
  if (info.unlimited) return "Süresiz";
  if (!info.expiresAt) return "—";
  const d = daysLeft(info.expiresAt);
  const date = formatLicenseDate(info.expiresAt);
  if (d == null) return date;
  if (d < 0) return `Süresi doldu (${date})`;
  if (d === 0) return `Bugün bitiyor (${date})`;
  return `${d} gün (${date})`;
}

type Security = NonNullable<LicenseAdminInfo["features"]>["security"];

function securityItems(sec: Security): string[] {
  const items: string[] = [];
  if (sec.ipRestriction) items.push(sec.allowedIps.length ? `IP kısıtlaması (${sec.allowedIps.length} izinli IP)` : "IP kısıtlaması (IP tanımlı değil)");
  if (sec.onlineVerification) items.push(sec.verificationPeriodDays != null ? `Online doğrulama — çevrimdışı tolerans ${sec.verificationPeriodDays} gün` : "Online doğrulama");
  if (sec.macCheck) items.push("MAC kontrolü");
  if (sec.maxDevices != null) items.push(`En fazla ${sec.maxDevices} cihaz`);
  return items.length ? items : ["Güvenlik şablonu tanımlı"];
}

/** Yalnızca lic'te tanımlı şablon özellikleri — yoksa hiçbir şey render etmez */
function FeatureCards({ info }: { info: LicenseAdminInfo }) {
  const f = info.features;
  if (!f || (f.maxUsers == null && !f.demo.active && !f.security.enabled)) return null;
  const used = info.usage?.activeStaffCount ?? null;
  const full = f.maxUsers != null && used != null && used >= f.maxUsers;
  const demoSub = [f.demo.days != null ? `${f.demo.days} günlük` : null, f.demo.remainingDays != null ? `${f.demo.remainingDays} gün kaldı` : null].filter(Boolean).join(" · ");
  return <div className="license-feature-grid">
    {f.maxUsers != null && <div>
      <p className="label">Kullanıcı Limiti</p>
      <p className={`value${full ? " full" : ""}`}>{used ?? "—"} / {f.maxUsers} aktif kullanıcı</p>
    </div>}
    {f.demo.active && <div className="demo">
      <p className="label">Lisans Türü</p>
      <p className="value">Demo</p>
      <p className="sub">{demoSub || "Demo süresi"}</p>
    </div>}
    {f.security.enabled && <div>
      <p className="label">Güvenlik Politikası</p>
      <ul>{securityItems(f.security).map(t => <li key={t}>• {t}</li>)}</ul>
    </div>}
  </div>;
}

/** Ayarlar › Lisans — yalnızca lisans anahtarı güncellenir; alan adı sunucudan alınır */
export default function LicenseSettings({ token }: { token: string }) {
  const [info, setInfo] = useState<LicenseAdminInfo | null>(null);
  const [error, setError] = useState("");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<Toast>(null);

  useEffect(() => {
    let cancelled = false;
    request<LicenseAdminInfo>("/admin/license/info", token)
      .then(value => { if (!cancelled) setInfo(value); })
      .catch(reason => { if (!cancelled) setError((reason as Error).message); });
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const k = key.trim();
    if (saving) return;
    if (!k) return setToast({ kind: "err", text: "Lisans anahtarını girin." });
    setSaving(true);
    try {
      const next = await request<LicenseAdminInfo>("/admin/license/info", token, { method: "PUT", body: JSON.stringify({ expectedKey: k }) });
      setInfo(next);
      setKey("");
      setToast({ kind: "ok", text: "Lisans doğrulandı ve kaydedildi." });
    } catch (reason) {
      setToast({ kind: "err", text: (reason as Error).message || "Lisans doğrulanamadı" });
    } finally {
      setSaving(false);
    }
  }

  const badge = !info ? null : !info.enabled
    ? <span className="license-badge off"><i />Kapalı</span>
    : info.valid
      ? <span className="license-badge on"><i />{info.graceMode ? "Çalışıyor (tolerans)" : "Çalışıyor"}</span>
      : <span className="license-badge bad"><i />Geçersiz</span>;

  const rows: Array<[string, string]> = info ? [
    ["Firma", info.companyName || "—"],
    ["Ürün / Paket", productPackageLabel(info)],
    ["Lisanslı Alan Adı", info.domain || "—"],
    ["Başlangıç", formatLicenseDate(info.startsAt)],
    ["Kalan Süre / Bitiş", remainingLabel(info)],
    ["Son Kontrol", formatDateTime(info.checkedAt)],
  ] : [];

  return <form className="settings-content" onSubmit={save}>
    {!info ? <div className="settings-loading">{error || "Lisans bilgisi yükleniyor..."}</div> : <>
      <section className="settings-card">
        <div className="license-settings-head">
          <div><h3>Lisans durumu</h3><p>{info.enabled && !info.valid ? info.message : "Alan adı sunucudan otomatik alınır."}</p></div>
          {badge}
        </div>
        <dl className="license-grid">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd title={v}>{v}</dd></div>)}</dl>
        <FeatureCards info={info} />
        <div className="smtp-form-grid license-key-field">
          <label className="smtp-password-field">Lisans Anahtarı
            <input autoComplete="off" spellCheck={false} maxLength={512} value={key} onChange={event => setKey(event.target.value)} placeholder={info.expectedKeyMasked ? `Kayıtlı: ${info.expectedKeyMasked}` : "Lisans anahtarınızı girin"} />
            <small>Kaydetmeden önce lisans sunucusunda doğrulanır; geçersizse kaydedilmez.</small>
          </label>
        </div>
      </section>
      <div className="settings-save">
        <div role="status"><span>Son geçerli doğrulama: {formatDateTime(info.lastValidAt)}</span></div>
        <button className="settings-button settings-button-primary" disabled={saving || !key.trim()}><ShieldCheck size={16} /> {saving ? "Doğrulanıyor..." : "Kaydet ve Doğrula"}</button>
      </div>
    </>}
    {toast && <div className={`license-toast ${toast.kind}`} role="status"><span>{toast.text}</span><button type="button" onClick={() => setToast(null)}>Kapat</button></div>}
  </form>;
}
