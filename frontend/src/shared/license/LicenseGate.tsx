import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  CalendarClock,
  CalendarX,
  CirclePause,
  CircleX,
  Clock,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  WifiOff,
  X,
  type LucideIcon,
} from "lucide-react";
import { LICENSE_INVALID_EVENT } from "../api";
import {
  formatLicenseDate,
  isLicenseStatus,
  licenseApi,
  productPackageLabel,
  type LicenseReason,
  type LicenseStatus,
} from "./licenseTypes";
import "./license.css";

type GateState = "loading" | "open" | "locked";

/**
 * Tüm paneli sarar. Lisans geçersizse (açılışta veya bir API 403 LICENSE_INVALID döndüğünde)
 * panel yerine kilit ekranı gösterilir.
 */
export function LicenseGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>("loading");
  const [status, setStatus] = useState<LicenseStatus | null>(null);

  useEffect(() => {
    let alive = true;
    void licenseApi.status().then(r => {
      if (!alive) return;
      if (r.ok) {
        setStatus(r.status);
        setState(r.status.valid ? "open" : "locked");
      } else {
        // Durum ucu okunamadıysa arayüzü kilitleme; sunucu koruması zaten çalışır.
        setState("open");
      }
    });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    function onInvalid(event: Event) {
      const detail = (event as CustomEvent<unknown>).detail;
      if (isLicenseStatus(detail)) setStatus(detail);
      else void licenseApi.status().then(r => { if (r.ok) setStatus(r.status); });
      setState("locked");
    }
    window.addEventListener(LICENSE_INVALID_EVENT, onInvalid);
    return () => window.removeEventListener(LICENSE_INVALID_EVENT, onInvalid);
  }, []);

  const unlock = useCallback((next: LicenseStatus) => {
    setStatus(next);
    setState("open");
  }, []);

  if (state === "open") {
    const demo = status?.valid ? status.features?.demo : undefined;
    if (!demo?.active) return <>{children}</>;
    return <><DemoBanner remainingDays={demo.remainingDays} />{children}</>;
  }
  if (state === "loading") return <div className="license-screen"><span className="license-loading">Yükleniyor…</span></div>;
  return <LockScreen status={status} onUnlocked={unlock} onStatus={setStatus} />;
}

const DEMO_BANNER_KEY = "license-demo-banner-closed";

/** Yalnızca demo lisansta: üstte ince, kapatılabilir bant (oturum boyunca kapalı kalır) */
function DemoBanner({ remainingDays }: { remainingDays: number | null }) {
  const [closed, setClosed] = useState(() => {
    try { return sessionStorage.getItem(DEMO_BANNER_KEY) === "1"; } catch { return false; }
  });
  if (closed) return null;
  const text = remainingDays == null ? "Demo Lisans" : remainingDays <= 0 ? "Demo Lisans — bugün sona eriyor" : `Demo Lisans — ${remainingDays} gün kaldı`;
  function close() {
    try { sessionStorage.setItem(DEMO_BANNER_KEY, "1"); } catch { /* yok say */ }
    setClosed(true);
  }
  return <div className="license-demo-banner" role="status">
    <span>{text}</span>
    <button type="button" onClick={close} aria-label="Bandı kapat"><X size={14} /></button>
  </div>;
}

type Variant = "info" | "check" | "key";
type ReasonView = { title: string; icon: LucideIcon; tone: string; variant: Variant; allowOtherKey?: boolean };

const VIEWS: Record<Exclude<LicenseReason, "OK">, ReasonView> = {
  PAUSED: { title: "Lisans Durduruldu", icon: CirclePause, tone: "amber", variant: "info", allowOtherKey: true },
  SUSPENDED: { title: "Lisans Askıya Alındı", icon: Clock, tone: "orange", variant: "info", allowOtherKey: true },
  NOT_STARTED: { title: "Lisans Henüz Başlamadı", icon: CalendarClock, tone: "blue", variant: "info" },
  SERVER_UNREACHABLE: { title: "Lisans Sunucusuna Ulaşılamıyor", icon: WifiOff, tone: "slate", variant: "check" },
  SERVICE_DISABLED: { title: "Lisans Hizmeti Kapalı", icon: ShieldAlert, tone: "slate", variant: "check" },
  IP_NOT_ALLOWED: { title: "IP Erişim Kısıtlaması", icon: ShieldAlert, tone: "rose", variant: "check" },
  API_KEY_INVALID: { title: "Lisans Bağlantısı Geçersiz", icon: ShieldAlert, tone: "rose", variant: "check" },
  EXPIRED: { title: "Lisans Süresi Doldu", icon: CalendarX, tone: "rose", variant: "key" },
  CANCELLED: { title: "Lisans İptal Edildi", icon: CircleX, tone: "rose", variant: "key" },
  KEY_MISMATCH: { title: "Lisans Anahtarı Geçersiz", icon: KeyRound, tone: "rose", variant: "key" },
  NOT_CONFIGURED: { title: "Lisans Etkinleştirme", icon: KeyRound, tone: "brand", variant: "key" },
  NO_ACTIVE_LICENSE: { title: "Aktif Lisans Bulunamadı", icon: KeyRound, tone: "brand", variant: "key" },
};

function viewFor(status: LicenseStatus | null): ReasonView {
  const reason = status?.reason;
  if (!reason || reason === "OK") return VIEWS.NO_ACTIVE_LICENSE;
  return VIEWS[reason] ?? VIEWS.NO_ACTIVE_LICENSE;
}

function hasInfo(s: LicenseStatus | null): s is LicenseStatus {
  return Boolean(s && (s.companyName || s.productName || s.packageName || s.startsAt || s.expiresAt));
}

function InfoCard({ status }: { status: LicenseStatus }) {
  const rows: Array<[string, string]> = [
    ["Firma", status.companyName || "—"],
    ["Ürün / Paket", productPackageLabel(status)],
    ["Alan Adı", status.domain || "—"],
  ];
  if (status.startsAt) rows.push(["Başlangıç", formatLicenseDate(status.startsAt)]);
  if (status.unlimited) rows.push(["Bitiş", "Süresiz"]);
  else if (status.expiresAt) rows.push(["Bitiş", formatLicenseDate(status.expiresAt)]);
  return <dl className="license-info">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

function LockScreen({ status, onUnlocked, onStatus }: {
  status: LicenseStatus | null;
  onUnlocked: (s: LicenseStatus) => void;
  onStatus: (s: LicenseStatus) => void;
}) {
  const view = viewFor(status);
  const [showKey, setShowKey] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"check" | "activate" | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => { setShowKey(false); setError(""); }, [status?.reason]);

  const keyVisible = view.variant === "key" || showKey;
  const Icon = view.icon;

  async function check() {
    setBusy("check"); setError(""); setNote("");
    const r = await licenseApi.refresh();
    setBusy(null);
    if (!r.ok) return setError(r.message);
    if (r.status.valid) return onUnlocked(r.status);
    onStatus(r.status);
    setNote("Durum güncellendi.");
  }

  async function activate(event: FormEvent) {
    event.preventDefault();
    const k = key.trim();
    if (!k) return setError("Lisans anahtarını girin.");
    setBusy("activate"); setError(""); setNote("");
    const r = await licenseApi.activate(k);
    setBusy(null);
    if (r.ok) return onUnlocked(r.status);
    if (r.code === "LICENSE_ALREADY_ACTIVE" && r.status?.valid) return onUnlocked(r.status);
    setError(r.message);
  }

  return <div className="license-screen">
    <div className="license-card">
      <div className={`license-icon tone-${view.tone}`}><Icon size={30} strokeWidth={1.8} /></div>
      <h1>{view.title}</h1>
      <p className="license-message">{status?.message || "Bu kurulum için geçerli bir lisans bulunamadı."}</p>
      {status?.reason === "NOT_STARTED" && status.startsAt && <p className="license-start">Başlangıç tarihi: {formatLicenseDate(status.startsAt)}</p>}

      {view.variant !== "check" && hasInfo(status) && <InfoCard status={status} />}

      {error && <p className="license-alert error" role="alert">{error}</p>}
      {note && !error && <p className="license-alert" role="status">{note}</p>}

      {keyVisible ? <form className="license-form" onSubmit={activate}>
        <label>
          <span>Lisans Anahtarı *</span>
          <input value={key} onChange={event => setKey(event.target.value)} autoComplete="off" spellCheck={false} autoFocus />
        </label>
        <button className="license-primary" disabled={busy !== null}>
          <KeyRound size={16} />{busy === "activate" ? "Doğrulanıyor…" : "Doğrula ve Aktif Et"}
        </button>
        {view.variant !== "key" && <button type="button" className="license-link" onClick={() => setShowKey(false)}>Vazgeç</button>}
      </form> : <div className="license-form">
        <button type="button" className="license-primary" onClick={() => void check()} disabled={busy !== null}>
          <RefreshCw size={16} />{busy === "check" ? "Kontrol ediliyor…" : "Durumu Kontrol Et"}
        </button>
        {view.allowOtherKey && <button type="button" className="license-link" onClick={() => setShowKey(true)}>Farklı bir lisans anahtarı gir</button>}
      </div>}
    </div>
  </div>;
}
