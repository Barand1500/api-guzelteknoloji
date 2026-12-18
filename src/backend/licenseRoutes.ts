import { Router, type Request, type Response } from "express";
import { requireAuth } from "./auth.js";
import { initDatabase, pool } from "./database.js";
import { createRateLimiter, requestIp } from "./rateLimit.js";
import {
  createLicenseGuard,
  LicenseManager,
  publicLicenseStatus,
  readLicenseConfig,
  type LicenseActionResult,
  type LicenseConfig,
  type LicenseStore,
  type StoredLicenseState,
} from "./license/licenseCore.js";

/**
 * Lisans durumu mevcut `api_settings` tablosunda saklanır: id=2 satırı, nullable `json_value` sütununda JSON.
 * (id=1 satırı servis açık/kapalı bayrağıdır ve değişmez.)
 */
const LICENSE_ROW_ID = 2;
let columnReady: Promise<void> | null = null;

function ensureJsonValueColumn(): Promise<void> {
  if (!columnReady) {
    columnReady = (async () => {
      await initDatabase();
      const [rows] = await pool.query<any[]>(
        "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='api_settings' AND COLUMN_NAME='json_value' LIMIT 1",
      );
      if (!rows.length) await pool.query("ALTER TABLE api_settings ADD COLUMN json_value LONGTEXT NULL");
    })().catch(error => { columnReady = null; throw error; });
  }
  return columnReady;
}

const settingsLicenseStore: LicenseStore = {
  async load(): Promise<StoredLicenseState | null> {
    await ensureJsonValueColumn();
    const [rows] = await pool.query<any[]>("SELECT json_value FROM api_settings WHERE id=?", [LICENSE_ROW_ID]);
    const raw = rows[0]?.json_value;
    if (typeof raw !== "string" || !raw.trim()) return null;
    try { return JSON.parse(raw) as StoredLicenseState; } catch { return null; }
  },
  async save(state: StoredLicenseState): Promise<void> {
    await ensureJsonValueColumn();
    await pool.query(
      "INSERT INTO api_settings(id,value,json_value) VALUES(?, 'license', ?) ON DUPLICATE KEY UPDATE json_value=VALUES(json_value)",
      [LICENSE_ROW_ID, JSON.stringify(state)],
    );
  },
};

let config: LicenseConfig | null = null;
const licenseConfig = () => config ??= readLicenseConfig(process.env, { extraDomainFallbacks: [process.env.PUBLIC_BASE_URL] });

export const licenseManager = new LicenseManager({ config: licenseConfig, store: settingsLicenseStore });

const MIN = 60_000;
const refreshLimit = createRateLimiter({ name: "license-refresh", windowMs: MIN, max: 10, key: requestIp, message: "Çok sık kontrol edildi. Lütfen biraz sonra tekrar deneyin." });
const activateLimit = createRateLimiter({ name: "license-activate", windowMs: 10 * MIN, max: 10, key: requestIp });

function sendResult(response: Response, result: LicenseActionResult, okMessage: string) {
  if (result.ok) return void response.json({ success: true, message: okMessage, data: publicLicenseStatus(result.status) });
  response.status(result.httpStatus).json({ success: false, code: result.code, message: result.message, details: publicLicenseStatus(result.status) });
}

export const licenseRoutes = Router();

/* Herkese açık — lisans korumasından muaf */
licenseRoutes.get("/api/public/license", async (request, response) => {
  response.json({ success: true, data: publicLicenseStatus(await licenseManager.statusFor(requestIp(request))) });
});
licenseRoutes.post("/api/public/license/refresh", refreshLimit, async (request, response) => {
  response.json({ success: true, data: publicLicenseStatus(await licenseManager.statusFor(requestIp(request), true)) });
});
licenseRoutes.post("/api/public/license/activate", activateLimit, async (request, response) => {
  sendResult(response, await licenseManager.activate(request.body?.expectedKey, requestIp(request)), "Lisans doğrulandı ve etkinleştirildi");
});

/** Bu panelde personel yok; tek hesap .env'deki yöneticidir */
async function adminInfoWithUsage() {
  return { ...(await licenseManager.adminInfo()), usage: { activeStaffCount: 1 } };
}

/* Yalnızca yönetici (panelde tek hesap yöneticidir) */
licenseRoutes.get("/admin/license/info", requireAuth, async (_request, response) => {
  response.json({ success: true, data: await adminInfoWithUsage() });
});
licenseRoutes.put("/admin/license/info", requireAuth, activateLimit, async (request, response) => {
  const result = await licenseManager.updateKey(request.body?.expectedKey, requestIp(request));
  if (!result.ok) return sendResult(response, result, "");
  response.json({ success: true, message: "Lisans doğrulandı ve kaydedildi", data: await adminInfoWithUsage() });
});

/**
 * Korunan API yolları: /admin, /auth, /login, /v1, /api.
 * Muaf: healthcheck, /api/public/license*, banka 3D geri dönüşleri. Arayüz dosyaları ve /uploads korunmaz.
 */
const PROTECTED = [/^\/admin(\/|$)/, /^\/auth(\/|$)/, /^\/login\/settings\/?$/, /^\/v1(\/|$)/, /^\/api(\/|$)/];
const EXEMPT = [/^\/health\/?$/, /^\/v1\/tahsilat\/health\/?$/, /^\/api\/public\/license(\/|$)/, /^\/v1\/tahsilat\/payments\/callback(\/|$)/];

export const licenseGuard = createLicenseGuard(
  licenseManager,
  req => {
    const path = (req as Request).path || "/";
    if (!PROTECTED.some(re => re.test(path))) return true;
    return EXEMPT.some(re => re.test(path));
  },
  // trust proxy=1 → nginx'in gördüğü gerçek istemci IP'si
  req => requestIp(req as Request),
);
