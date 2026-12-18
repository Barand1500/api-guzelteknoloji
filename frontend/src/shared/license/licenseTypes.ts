export type LicenseReason =
  | "OK"
  | "PAUSED"
  | "SUSPENDED"
  | "CANCELLED"
  | "EXPIRED"
  | "NOT_STARTED"
  | "KEY_MISMATCH"
  | "NO_ACTIVE_LICENSE"
  | "NOT_CONFIGURED"
  | "SERVER_UNREACHABLE"
  | "SERVICE_DISABLED"
  | "API_KEY_INVALID"
  | "IP_NOT_ALLOWED";

/** Şablon özellikleri — lic'te tanımlı değilse hepsi kapalı/sınırsız gelir */
export type LicenseFeatures = {
  maxUsers: number | null;
  minUsers: number | null;
  demo: { active: boolean; days: number | null; remainingDays: number | null };
  security: {
    enabled: boolean;
    ipRestriction: boolean;
    allowedIps: string[];
    onlineVerification: boolean;
    verificationPeriodDays: number | null;
    macCheck: boolean;
    maxDevices: number | null;
  };
};

export type LicenseStatus = {
  enabled: boolean;
  valid: boolean;
  reason: LicenseReason;
  message: string;
  companyName: string | null;
  productName: string | null;
  packageName: string | null;
  domain: string | null;
  startsAt: string | null;
  expiresAt: string | null;
  unlimited: boolean;
  checkedAt: string;
  graceMode: boolean;
  /** Eski sunucu sürümlerinde olmayabilir */
  features?: LicenseFeatures;
};

export type LicenseAdminInfo = LicenseStatus & {
  mode: "A" | "B" | "none";
  keySource: "db" | "env" | "none";
  expectedKeyMasked: string | null;
  lastValidAt: string | null;
  usage?: { activeStaffCount: number | null };
};

export function isLicenseStatus(v: unknown): v is LicenseStatus {
  return Boolean(v && typeof v === "object" && "reason" in v && "valid" in v);
}

type Envelope<T> = { success?: boolean; message?: string; code?: string; data?: T; details?: unknown };

export type LicenseCallResult =
  | { ok: true; status: LicenseStatus }
  | { ok: false; httpStatus: number; code: string | null; message: string; status: LicenseStatus | null };

/** /api/public/license* — shared/api.ts'den bağımsız (kilit sinyali döngüsü olmasın) */
async function call(path: string, init?: RequestInit): Promise<LicenseCallResult> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
    });
  } catch {
    return { ok: false, httpStatus: 0, code: "NETWORK", message: "Sunucuya ulaşılamadı.", status: null };
  }
  let json: Envelope<LicenseStatus> | null = null;
  try {
    json = (await res.json()) as Envelope<LicenseStatus>;
  } catch {
    json = null;
  }
  if (res.ok && json?.success && isLicenseStatus(json.data)) return { ok: true, status: json.data };
  return {
    ok: false,
    httpStatus: res.status,
    code: json?.code ?? null,
    message: json?.message || "İstek başarısız.",
    status: isLicenseStatus(json?.details) ? json.details : null,
  };
}

export const licenseApi = {
  status: () => call("/api/public/license", { method: "GET" }),
  refresh: () => call("/api/public/license/refresh", { method: "POST" }),
  activate: (expectedKey: string) =>
    call("/api/public/license/activate", { method: "POST", body: JSON.stringify({ expectedKey }) }),
};

/** YYYY-MM-DD → GG.AA.YYYY */
export function formatLicenseDate(day: string | null | undefined): string {
  if (!day) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : day;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("tr-TR", { timeZone: "Europe/Istanbul", dateStyle: "short", timeStyle: "short" });
}

function istanbulToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Bitişe kalan gün (İstanbul günü); bitiş yoksa null */
export function daysLeft(expiresAt: string | null | undefined): number | null {
  if (!expiresAt) return null;
  const [y, m, d] = expiresAt.slice(0, 10).split("-").map(Number);
  const [ty, tm, td] = istanbulToday().split("-").map(Number);
  if (!y || !m || !d || !ty || !tm || !td) return null;
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86_400_000);
}

export function productPackageLabel(s: Pick<LicenseStatus, "productName" | "packageName">): string {
  return [s.productName, s.packageName].filter(Boolean).join(" / ") || "—";
}
