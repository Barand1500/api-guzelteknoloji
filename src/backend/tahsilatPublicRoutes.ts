/**
 * AnyPay ↔ merkez köprüsü
 * Base: https://api.guzelteknoloji.com/v1/tahsilat
 * Header: X-API-Key
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { lookupBinByDigits } from "./binsBootstrap.js";
import { apiKeyForCategory, InputError } from "./categories.js";
import { initDatabase, pool } from "./database.js";
import { recordKeyUsage } from "./keyQuota.js";
import { listTahsilatChangeLog } from "./tahsilatAdminService.js";
import {
  completeTenantPayment,
  reverseTenantPayment,
  startTenantPayment,
} from "./payments/service.js";
import {
  ensureAllTahsilatCatalog,
  ensureTahsilatResource,
  isPublicTahsilatResource,
  listTahsilatResource,
  TAHSILAT_RESOURCES,
  type TahsilatResource,
} from "./tahsilatCatalog.js";

export const tahsilatPublicRoutes = Router();

const publicBaseUrl = (request: Request) =>
  String(process.env.PUBLIC_BASE_URL || `${request.protocol}://${request.get("host")}`).replace(
    /\/$/,
    "",
  );

async function serviceEnabled(_request: Request, response: Response, next: NextFunction) {
  await initDatabase();
  const [rows] = await pool.query<any[]>("SELECT value FROM api_settings WHERE id=1");
  if (rows[0]?.value === "0") {
    return response.status(503).json({ success: false, message: "API şu anda kapalı" });
  }
  next();
}

async function authorizeResource(request: Request, resource: TahsilatResource) {
  const category = await ensureTahsilatResource(resource);
  const apiKey = String(request.headers["x-api-key"] || request.query.apiKey || "").trim();
  const key = await apiKeyForCategory(apiKey, category.id);
  if (!key) throw new InputError("Bu Tahsilat API için geçerli bir X-API-Key gerekli", 401);
  return { category, keyId: String(key.id) };
}

async function track(request: Request, keyId: string, categoryId: number) {
  await recordKeyUsage(
    keyId,
    { categoryId },
    String(request.headers.origin || request.headers.referer || request.headers.host || ""),
  );
}

/** Katalog özeti — hangi yollar açık */
tahsilatPublicRoutes.get("/v1/tahsilat", serviceEnabled, async (request, response) => {
  await ensureAllTahsilatCatalog();
  response.json({
    success: true,
    service: "guzel-teknoloji-tahsilat",
    base: `${publicBaseUrl(request)}/v1/tahsilat`,
    resources: TAHSILAT_RESOURCES,
    auth: "X-API-Key",
    note: "AnyPay API Ayarları: remoteBaseUrl = .../v1/tahsilat",
  });
});

tahsilatPublicRoutes.get("/v1/tahsilat/health", serviceEnabled, async (_request, response) => {
  await ensureAllTahsilatCatalog();
  response.json({ success: true, enabled: true, resources: TAHSILAT_RESOURCES });
});

/** BIN lookup — :resource'tan önce */
tahsilatPublicRoutes.get(
  "/v1/tahsilat/bins/lookup",
  serviceEnabled,
  async (request, response) => {
    const { category, keyId } = await authorizeResource(request, "bins");
    const digits = String(request.query.bin || request.query.card || request.query.digits || "");
    const hit = await lookupBinByDigits(digits, publicBaseUrl(request));
    await track(request, keyId, category.id);
    response.json({
      success: true,
      resource: "bins",
      category: { id: category.id, name: category.name, slug: category.slug },
      data: hit,
    });
  },
);

/** Merkezi Tahsilat değişiklik günlüğü — :resource'tan önce */
tahsilatPublicRoutes.get(
  "/v1/tahsilat/changelog",
  serviceEnabled,
  async (request, response) => {
    const { category, keyId } = await authorizeResource(request, "banks");
    const limit = Number(request.query.limit || 100);
    const data = await listTahsilatChangeLog(limit);
    await track(request, keyId, category.id);
    response.json({ success: true, resource: "changelog", data });
  },
);

  /**
   * Merkezi 3D başlatma (A motoru).
   * AnyPay yalnızca Api Ayarları açıkken buraya POST eder.
   * Kapalı AnyPay panelleri bu ucu kullanmaz — kendi /api/payments/3d yolları kalır.
   */
tahsilatPublicRoutes.post(
  "/v1/tahsilat/payments/start",
  serviceEnabled,
  async (request, response) => {
    const { category, keyId } = await authorizeResource(request, "virtual-pos");
    await track(request, keyId, category.id);
    const result = await startTenantPayment(
      keyId,
      request.body || {},
      `${publicBaseUrl(request)}/v1/tahsilat`,
    );
    response.json({ success: true, data: result });
  },
);

/** Merkezi iptal/iade (void/refund) — AnyPay reversePayment source=central */
tahsilatPublicRoutes.post(
  "/v1/tahsilat/payments/reverse",
  serviceEnabled,
  async (request, response) => {
    const { category, keyId } = await authorizeResource(request, "virtual-pos");
    await track(request, keyId, category.id);
    const result = await reverseTenantPayment(keyId, request.body || {});
    response.json({ success: true, data: result });
  },
);

/**
 * Banka → merkez callback (Api AÇIK).
 * Yerel /api/payments/3d/* değil; session UUID + firma domain ile AnyPay'e 303.
 */
tahsilatPublicRoutes.all(
  "/v1/tahsilat/payments/callback/:sessionId",
  async (request, response) => {
    const outcome = String(request.query.outcome || "fail") === "ok" ? "ok" : "fail";
    // outcome bizim eklediğimiz parametre; bankanın imzaladığı alanlara karışmasın
    const { outcome: _outcome, ...query } = request.query as Record<string, unknown>;
    const body = {
      ...query,
      ...(request.body && typeof request.body === "object" ? request.body : {}),
    };
    const result = await completeTenantPayment(String(request.params.sessionId), outcome, body);
    // target yalnızca resolveReturnTarget çıktısı (https origin + sabit path)
    response.redirect(303, result.target);
  },
);

tahsilatPublicRoutes.get(
  "/v1/tahsilat/:resource",
  serviceEnabled,
  async (request, response) => {
    const resource = String(request.params.resource || "").toLowerCase();
    if (!isPublicTahsilatResource(resource)) {
      throw new InputError(
        `Bilinmeyen kaynak. Geçerli: ${TAHSILAT_RESOURCES.join(", ")}`,
        404,
      );
    }
    const { category, keyId } = await authorizeResource(request, resource);
    const result = await listTahsilatResource(resource, publicBaseUrl(request), {
      province: String(request.query.province || ""),
      il: String(request.query.il || ""),
      provinceId: String(request.query.provinceId || ""),
      ilId: String(request.query.ilId || ""),
    });
    await track(request, keyId, category.id);
    response.json({
      success: true,
      resource: result.resource,
      category: result.category,
      data: result.data,
    });
  },
);
