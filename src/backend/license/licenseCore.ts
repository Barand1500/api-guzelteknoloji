/**
 * Harici lisans doğrulaması — lic.guzelteknoloji.com
 *
 * Bu dosya veritabanından ve Express'ten bağımsızdır; depolama `LicenseStore` ile dışarıdan verilir.
 * Aynı dosya anypay-tahsilat ve api-guzelteknoloji projelerinde birebir kullanılır.
 *
 * Mod A (LICENSE_AUTH_EMAIL + LICENSE_AUTH_PASSWORD): /api/yetki/giris → JWT → /api/lisanslar
 * Mod B (LICENSE_API_KEY): POST /api/erisim/paket-kontrol (x-api-key)
 * İkisi de tanımlıysa Mod A kullanılır.
 */

export type LicenseReason =
  | 'OK'
  | 'PAUSED'
  | 'SUSPENDED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'NOT_STARTED'
  | 'KEY_MISMATCH'
  | 'NO_ACTIVE_LICENSE'
  | 'NOT_CONFIGURED'
  | 'SERVER_UNREACHABLE'
  | 'SERVICE_DISABLED'
  | 'API_KEY_INVALID'
  | 'IP_NOT_ALLOWED';

/**
 * Şablon bazlı opsiyonel özellikler. lic tarafında şablonda/lisansta tanımlı değilse
 * hepsi "kapalı/sınırsız" döner ve hiçbir akışı etkilemez.
 */
export type LicenseFeatures = {
  /** null = sınırsız */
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

export function emptyFeatures(): LicenseFeatures {
  return {
    maxUsers: null,
    minUsers: null,
    demo: { active: false, days: null, remainingDays: null },
    security: {
      enabled: false,
      ipRestriction: false,
      allowedIps: [],
      onlineVerification: false,
      verificationPeriodDays: null,
      macCheck: false,
      maxDevices: null,
    },
  };
}

export type LicenseStatus = {
  enabled: boolean;
  valid: boolean;
  reason: LicenseReason;
  message: string;
  companyName: string | null;
  productName: string | null;
  packageName: string | null;
  domain: string | null;
  /** YYYY-MM-DD (Europe/Istanbul) */
  startsAt: string | null;
  /** YYYY-MM-DD (Europe/Istanbul) */
  expiresAt: string | null;
  unlimited: boolean;
  /** ISO zaman damgası */
  checkedAt: string;
  /** Lisans sunucusuna ulaşılamadı; son geçerli durumla tolerans süresinde çalışılıyor */
  graceMode: boolean;
  /** Şablon özellikleri (kullanıcı sayısı, demo, güvenlik) */
  features: LicenseFeatures;
};

export type LicenseMode = 'A' | 'B' | 'none';

export type LicenseConfig = {
  enabled: boolean;
  apiUrl: string;
  apiKey: string;
  authEmail: string;
  authPassword: string;
  domain: string;
  productId: string;
  packageId: string;
  envExpectedKey: string;
  cacheTtlMs: number;
  graceMs: number;
};

export type StoredLicenseState = {
  expectedKey?: string;
  lastValidAtMs?: number;
  lastValidStatus?: LicenseStatus | null;
  updatedAt?: string;
};

export interface LicenseStore {
  load(): Promise<StoredLicenseState | null>;
  save(state: StoredLicenseState): Promise<void>;
}

export const DEFAULT_LICENSE_API_URL = 'https://lic.guzelteknoloji.com/api/erisim/paket-kontrol';
export const LICENSE_TIME_ZONE = 'Europe/Istanbul';

const TOKEN_CACHE_MS = 20 * 60 * 60 * 1000;
const TEMPLATE_CACHE_MS = 5 * 60 * 1000;
const PERSIST_INTERVAL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

export const LICENSE_MESSAGES: Record<LicenseReason, string> = {
  OK: 'Lisans geçerli.',
  PAUSED: 'Lisansınız geçici olarak durdurulmuştur.',
  SUSPENDED: 'Lisansınız geçici olarak askıya alınmıştır.',
  CANCELLED: 'Lisansınız iptal edilmiştir.',
  EXPIRED: 'Lisans süreniz dolmuştur.',
  NOT_STARTED: 'Lisansınızın başlangıç tarihi henüz gelmedi.',
  KEY_MISMATCH: 'Lisans anahtarı bu alan adı için geçerli değil.',
  NO_ACTIVE_LICENSE: 'Bu alan adı için aktif bir lisans bulunamadı.',
  NOT_CONFIGURED: 'Lisans anahtarı girilmemiş.',
  SERVER_UNREACHABLE: 'Lisans sunucusuna şu anda ulaşılamıyor.',
  SERVICE_DISABLED: 'Lisans doğrulama hizmeti bu kurulum için kapalı.',
  API_KEY_INVALID: 'Lisans sunucusu erişim bilgileri geçersiz.',
  IP_NOT_ALLOWED: 'Bu IP adresinden erişime izin verilmiyor.',
};

/* ------------------------------------------------------------------ */
/* Ortam değişkenleri                                                  */
/* ------------------------------------------------------------------ */

function envBool(raw: string | undefined): boolean | null {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return null;
  if (['1', 'true', 'yes', 'on', 'evet'].includes(v)) return true;
  if (['0', 'false', 'no', 'off', 'hayir', 'hayır'].includes(v)) return false;
  return null;
}

function envNumber(raw: string | undefined, fallback: number, min: number): number {
  const n = Number(String(raw ?? '').trim());
  if (!String(raw ?? '').trim() || !Number.isFinite(n)) return fallback;
  return Math.max(min, n);
}

/** https://www.ornek.com:8080/yol → ornek.com */
export function normalizeDomain(raw: string | null | undefined): string {
  let v = String(raw ?? '').trim().toLowerCase();
  if (!v) return '';
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  v = v.split(/[/?#]/)[0] ?? '';
  v = v.replace(/^[^@]*@/, '');
  if (v.startsWith('[')) {
    const end = v.indexOf(']');
    v = end > 0 ? v.slice(1, end) : v;
  } else {
    v = v.replace(/:\d+$/, '');
  }
  v = v.replace(/^www\./, '').replace(/\.+$/, '');
  return v;
}

/**
 * .env okuma. Alan adı: LICENSE_DOMAIN → FRONTEND_URL → CORS_ORIGIN (ilk) → ek yedekler.
 */
export function readLicenseConfig(
  env: Record<string, string | undefined> = process.env,
  opts: { extraDomainFallbacks?: Array<string | undefined> } = {},
): LicenseConfig {
  const explicit = envBool(env.LICENSE_ENABLED);
  const enabled = explicit ?? String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const firstCors = String(env.CORS_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .find(Boolean);
  const domainCandidates = [env.LICENSE_DOMAIN, env.FRONTEND_URL, firstCors, ...(opts.extraDomainFallbacks ?? [])];
  const domain = domainCandidates.map((d) => normalizeDomain(d)).find(Boolean) || '';
  return {
    enabled,
    apiUrl: String(env.LICENSE_API_URL || '').trim() || DEFAULT_LICENSE_API_URL,
    apiKey: String(env.LICENSE_API_KEY || '').trim(),
    authEmail: String(env.LICENSE_AUTH_EMAIL || '').trim(),
    authPassword: String(env.LICENSE_AUTH_PASSWORD || ''),
    domain,
    productId: String(env.LICENSE_PRODUCT_ID || '').trim(),
    packageId: String(env.LICENSE_PACKAGE_ID || '').trim(),
    envExpectedKey: String(env.LICENSE_EXPECTED_KEY || '').trim(),
    cacheTtlMs: envNumber(env.LICENSE_CACHE_TTL_SECONDS, 60, 1) * 1000,
    graceMs: envNumber(env.LICENSE_GRACE_HOURS, 24, 0) * 60 * 60 * 1000,
  };
}

export function licenseMode(config: LicenseConfig): LicenseMode {
  if (config.authEmail && config.authPassword) return 'A';
  if (config.apiKey) return 'B';
  return 'none';
}

/* ------------------------------------------------------------------ */
/* Tarih (Europe/Istanbul)                                             */
/* ------------------------------------------------------------------ */

const istanbulDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: LICENSE_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Verilen andaki İstanbul tarihi — YYYY-MM-DD */
export function istanbulDay(ms: number): string {
  const parts = istanbulDate.formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Lisans sunucusundan gelen tarihi İstanbul gününe çevirir.
 * Saat dilimi içermeyen değerler ("2026-12-31", "2026-12-31 23:59:59") yerel gün kabul edilir.
 */
export function toIstanbulDay(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : istanbulDay(raw.getTime());
  const s = String(raw).trim();
  if (!s) return null;
  const local = /^(\d{4}-\d{2}-\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/.exec(s);
  if (local) return local[1] ?? null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : istanbulDay(ms);
}

/* ------------------------------------------------------------------ */
/* Kayıt alanları (lic sunucusu yanıtı toleranslı okunur)              */
/* ------------------------------------------------------------------ */

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pathValue(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (!isRec(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function pickStr(obj: unknown, paths: string[]): string | null {
  for (const p of paths) {
    const v = pathValue(obj, p);
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

function pickRaw(obj: unknown, paths: string[]): unknown {
  for (const p of paths) {
    const v = pathValue(obj, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function truthy(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = String(v ?? '').trim().toLowerCase();
  return ['1', 'true', 'evet', 'yes', 'on'].includes(s);
}

const F = {
  key: ['lisans_anahtari', 'lisansAnahtari', 'anahtar', 'license_key', 'licenseKey', 'key'],
  status: ['durum', 'status'],
  unlimited: ['suresiz', 'sinirsiz', 'unlimited'],
  start: ['baslangic_tarihi', 'baslangicTarihi', 'baslangic', 'starts_at', 'startsAt'],
  end: ['bitis_tarihi', 'bitisTarihi', 'bitis', 'expires_at', 'expiresAt'],
  domain: ['domain', 'alan_adi', 'alanAdi', 'site', 'domainler'],
  productId: ['urun_id', 'urunId', 'urun.id', 'product_id'],
  packageId: ['paket_id', 'paketId', 'paket.id', 'package_id'],
  company: [
    'firma_adi', 'firmaAdi', 'musteri_adi', 'musteriAdi', 'firma', 'unvan',
    'musteri.firma_adi', 'musteri.firmaAdi', 'musteri.unvan', 'musteri.ad_soyad', 'musteri.adi', 'musteri.ad',
  ],
  product: ['urun_adi', 'urunAdi', 'urun.ad', 'urun.adi', 'urun.urun_adi', 'urun.isim', 'product_name'],
  package: ['paket_adi', 'paketAdi', 'paket.ad', 'paket.adi', 'paket.paket_adi', 'paket.isim', 'package_name'],
};

function recordDomains(rec: Rec): string[] {
  const raw = pickRaw(rec, F.domain);
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,\s]+/);
  return list.map((d) => normalizeDomain(typeof d === 'string' ? d : String(d ?? ''))).filter(Boolean);
}

function sameKey(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = String(a ?? '').trim().toLowerCase();
  const y = String(b ?? '').trim().toLowerCase();
  return Boolean(x) && x === y;
}

function normStatus(rec: Rec): string {
  return String(pickStr(rec, F.status) ?? '')
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/[\s_]+/g, '-');
}

type RecordInfo = Pick<
  LicenseStatus,
  'companyName' | 'productName' | 'packageName' | 'domain' | 'startsAt' | 'expiresAt' | 'unlimited'
>;

function recordInfo(rec: Rec | null, fallbackDomain: string): RecordInfo {
  if (!rec) {
    return {
      companyName: null, productName: null, packageName: null,
      domain: fallbackDomain || null, startsAt: null, expiresAt: null, unlimited: false,
    };
  }
  return {
    companyName: pickStr(rec, F.company),
    productName: pickStr(rec, F.product),
    packageName: pickStr(rec, F.package),
    domain: recordDomains(rec)[0] || fallbackDomain || null,
    startsAt: toIstanbulDay(pickRaw(rec, F.start)),
    expiresAt: toIstanbulDay(pickRaw(rec, F.end)),
    unlimited: truthy(pickRaw(rec, F.unlimited)),
  };
}

/** Tek kaydın durum/tarih/anahtar değerlendirmesi */
export function evaluateRecord(rec: Rec, expectedKey: string, today: string): LicenseReason {
  const durum = normStatus(rec);
  if (durum === 'durduruldu') return 'PAUSED';
  if (durum === 'askida') return 'SUSPENDED';
  if (durum === 'iptal' || durum === 'silindi' || durum === 'iptal-edildi') return 'CANCELLED';
  if (durum === 'suresi-dolmus' || durum === 'suresi-doldu') return 'EXPIRED';
  const unlimited = truthy(pickRaw(rec, F.unlimited));
  const end = toIstanbulDay(pickRaw(rec, F.end));
  if (!unlimited && end && end < today) return 'EXPIRED';
  const start = toIstanbulDay(pickRaw(rec, F.start));
  if (start && start > today) return 'NOT_STARTED';
  if (!sameKey(pickStr(rec, F.key), expectedKey)) return 'KEY_MISMATCH';
  return 'OK';
}

/** Mod A: liste içinden domain (+ ürün/paket) eşleşen kaydı seçer; anahtar eşleşeni öne alır */
export function pickRecord(
  list: unknown[],
  opts: { domain: string; productId?: string; packageId?: string; expectedKey: string },
): Rec | null {
  const domain = normalizeDomain(opts.domain);
  const matches = list.filter((r): r is Rec => {
    if (!isRec(r)) return false;
    if (!recordDomains(r).includes(domain)) return false;
    if (opts.productId) {
      const p = pickStr(r, F.productId);
      if (p && p !== opts.productId) return false;
    }
    if (opts.packageId) {
      const p = pickStr(r, F.packageId);
      if (p && p !== opts.packageId) return false;
    }
    return true;
  });
  if (!matches.length) return null;
  const score = (r: Rec) => {
    let s = 0;
    if (sameKey(pickStr(r, F.key), opts.expectedKey)) s += 100;
    const d = normStatus(r);
    if (d === 'aktif' || d === 'active' || d === '') s += 10;
    return s;
  };
  return [...matches].sort((a, b) => {
    const diff = score(b) - score(a);
    if (diff) return diff;
    const ea = toIstanbulDay(pickRaw(a, F.end)) ?? '9999-12-31';
    const eb = toIstanbulDay(pickRaw(b, F.end)) ?? '9999-12-31';
    return eb.localeCompare(ea);
  })[0] ?? null;
}

/* ------------------------------------------------------------------ */
/* Şablon özellikleri                                                  */
/* ------------------------------------------------------------------ */

/** "Kullanıcı Sayısı" / "kullanici-sayisi" → kullanici_sayisi */
export function featureCode(raw: string): string {
  return raw
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g')
    .replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function parseMaybeJson(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (!t || (t[0] !== '{' && t[0] !== '[')) return v;
  try {
    return JSON.parse(t);
  } catch {
    return v;
  }
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

const FEATURE_CODE_FIELDS = [
  'kod', 'anahtar', 'key', 'code', 'slug', 'tip', 'ozellik_kodu', 'ozellik_anahtari',
  'ozellik.kod', 'ozellik.anahtar', 'ad', 'adi', 'name',
];

/**
 * Şablon özellik listesini { kod → deger } haritasına çevirir.
 * Dizi ([{ kod, deger }]) veya nesne ({ kullanici_sayisi: { ... } }) biçimini kabul eder.
 */
export function normalizeFeatureList(raw: unknown): Map<string, Rec> {
  const out = new Map<string, Rec>();
  const list = parseMaybeJson(raw);
  const add = (code: string, item: unknown) => {
    const key = featureCode(code);
    if (!key) return;
    let deger: unknown = item;
    if (isRec(item)) {
      if (item.aktif === false || item.aktif === 0 || item.aktif === '0') return;
      if ('deger' in item) deger = item.deger;
      else if ('value' in item) deger = item.value;
      else if ('ayarlar' in item) deger = item.ayarlar;
    }
    deger = parseMaybeJson(deger);
    out.set(key, isRec(deger) ? deger : {});
  };
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item === 'string') add(item, {});
      else if (isRec(item)) {
        const code = pickStr(item, FEATURE_CODE_FIELDS);
        if (code) add(code, item);
      }
    }
  } else if (isRec(list)) {
    for (const [k, v] of Object.entries(list)) {
      if (v === false || v === null) continue;
      add(k, v);
    }
  }
  return out;
}

function daysBetween(fromDay: string, toDay: string): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDay);
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toDay);
  if (!a || !b) return null;
  const ua = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const ub = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((ub - ua) / 86_400_000);
}

function parseIpList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,;]+/);
  return [...new Set(list.map((ip) => normalizeIp(String(ip ?? ''))).filter(Boolean))];
}

export function normalizeIp(raw: string): string {
  return String(raw || '').trim().toLowerCase().replace(/^::ffff:/, '');
}

/** Lisans kaydı + şablon özelliklerinden `features` hesaplar */
export function computeFeatures(rec: Rec | null, featureMap: Map<string, Rec>, today: string): LicenseFeatures {
  const f = emptyFeatures();
  if (!rec) return f;

  // a) Kullanıcı sayısı — yalnızca şablonda ekliyse (lic varsayılan kullanici_sayisi: 1 döndürür)
  const users = featureMap.get('kullanici_sayisi');
  if (users) {
    const tmaxRaw = toNum(users.max);
    const tmax = tmaxRaw != null && tmaxRaw > 0 ? Math.floor(tmaxRaw) : null;
    const lic = toNum(pickRaw(rec, ['kullanici_sayisi', 'kullaniciSayisi'])) ?? 0;
    const ek = toNum(pickRaw(rec, ['ek_kullanici', 'ekKullanici', 'ek_kullanici_sayisi'])) ?? 0;
    if (lic > 1 || ek > 0) {
      const total = Math.floor(Math.max(0, lic) + Math.max(0, ek));
      f.maxUsers = tmax != null ? Math.min(total, tmax) : total;
    } else {
      f.maxUsers = tmax;
    }
    const tmin = toNum(users.min);
    f.minUsers = tmin != null && tmin >= 0 ? Math.floor(tmin) : null;
  }

  // b) Demo süresi
  const demo = featureMap.get('demo_suresi');
  const unlimited = truthy(pickRaw(rec, F.unlimited));
  const typeText = ['lisans_tipi', 'lisans_tipi_adi', 'lisansTipi', 'lisansTipiAdi', 'lisans_tipi.ad', 'lisans_tipi.adi']
    .map((p) => pathValue(rec, p))
    .filter((v) => typeof v === 'string')
    .join(' ')
    .toLocaleLowerCase('tr-TR');
  if ((demo && !unlimited) || typeText.includes('demo')) {
    const end = toIstanbulDay(pickRaw(rec, F.end));
    const left = end ? daysBetween(today, end) : null;
    f.demo = {
      active: true,
      days: toNum(demo?.gun) ?? toNum(pickRaw(rec, ['kullanim_gunu', 'kullanimGunu'])) ?? null,
      remainingDays: left == null ? null : Math.max(0, left),
    };
  }

  // c) Güvenlik
  const sec = featureMap.get('guvenlik');
  if (sec) {
    const period = toNum(sec.dogrulama_periyot_gun);
    const maxDevices = toNum(sec.max_cihaz);
    f.security = {
      enabled: true,
      ipRestriction: truthy(sec.ip_kisitlama),
      allowedIps: parseIpList(pickRaw(rec, ['ip_adresi', 'ipAdresi', 'ip_adresleri', 'izinli_ipler'])),
      onlineVerification: truthy(sec.online_dogrulama),
      verificationPeriodDays: period != null && period >= 0 ? period : null,
      macCheck: truthy(sec.mac_kontrolu),
      maxDevices: maxDevices != null && maxDevices > 0 ? Math.floor(maxDevices) : null,
    };
  }
  return f;
}

/** Eski kayıtlarda features olmayabilir — eksikleri varsayılanla doldurur */
function sanitizeFeatures(raw: unknown): LicenseFeatures {
  const base = emptyFeatures();
  if (!isRec(raw)) return base;
  const demo = isRec(raw.demo) ? raw.demo : {};
  const sec = isRec(raw.security) ? raw.security : {};
  return {
    maxUsers: toNum(raw.maxUsers),
    minUsers: toNum(raw.minUsers),
    demo: {
      active: demo.active === true,
      days: toNum(demo.days),
      remainingDays: toNum(demo.remainingDays),
    },
    security: {
      enabled: sec.enabled === true,
      ipRestriction: sec.ipRestriction === true,
      allowedIps: Array.isArray(sec.allowedIps) ? sec.allowedIps.map((ip) => normalizeIp(String(ip))).filter(Boolean) : [],
      onlineVerification: sec.onlineVerification === true,
      verificationPeriodDays: toNum(sec.verificationPeriodDays),
      macCheck: sec.macCheck === true,
      maxDevices: toNum(sec.maxDevices),
    },
  };
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** IP kısıtlaması: geçerli durum + izinli liste dolu + IP listede değilse IP_NOT_ALLOWED */
export function applyIpRestriction(status: LicenseStatus, rawIp: string | null | undefined): LicenseStatus {
  if (!status.enabled || !status.valid) return status;
  const sec = status.features?.security;
  if (!sec?.enabled || !sec.ipRestriction || !sec.allowedIps.length) return status;
  const ip = normalizeIp(rawIp ?? '');
  if (!ip || LOOPBACK.has(ip) || sec.allowedIps.includes(ip)) return status;
  return { ...status, valid: false, reason: 'IP_NOT_ALLOWED', message: LICENSE_MESSAGES.IP_NOT_ALLOWED, graceMode: false };
}

/** Herkese açık yanıtlar için: izinli IP listesi dışarı verilmez */
export function publicLicenseStatus(status: LicenseStatus): LicenseStatus {
  const features = status.features ?? emptyFeatures();
  return { ...status, features: { ...features, security: { ...features.security, allowedIps: [] } } };
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                 */
/* ------------------------------------------------------------------ */

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Sunucuya ulaşılamadı (ağ, zaman aşımı, 5xx, JSON olmayan yanıt) — tolerans uygulanabilir */
export class LicenseUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LicenseUnreachableError';
  }
}

type HttpResult = { status: number; body: Rec | null };

async function httpJson(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<HttpResult> {
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (err) {
    throw new LicenseUnreachableError(err instanceof Error ? err.message : 'fetch failed');
  }
  if (res.status >= 500) throw new LicenseUnreachableError(`HTTP ${res.status}`);
  const text = await res.text().catch(() => '');
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new LicenseUnreachableError('Lisans sunucusu JSON dışı yanıt döndürdü');
  }
  return { status: res.status, body: isRec(body) ? body : null };
}

/* ------------------------------------------------------------------ */
/* Yönetici                                                            */
/* ------------------------------------------------------------------ */

export type LicenseActionResult =
  | { ok: true; status: LicenseStatus }
  | { ok: false; httpStatus: number; code: string; message: string; status: LicenseStatus };

export type LicenseManagerOptions = {
  config: LicenseConfig | (() => LicenseConfig);
  store: LicenseStore;
  fetchImpl?: FetchLike;
  now?: () => number;
  logger?: Pick<Console, 'warn' | 'info'>;
};

export class LicenseManager {
  private readonly store: LicenseStore;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly logger: Pick<Console, 'warn' | 'info'>;
  private readonly configSource: LicenseConfig | (() => LicenseConfig);

  private state: StoredLicenseState = {};
  private loaded = false;
  private loading: Promise<void> | null = null;
  private lastPersistMs = 0;

  private cached: { status: LicenseStatus; atMs: number } | null = null;
  private inflight: Promise<LicenseStatus> | null = null;

  private token: { value: string; expiresAtMs: number } | null = null;
  private templates: { list: unknown[]; atMs: number } | null = null;

  constructor(opts: LicenseManagerOptions) {
    this.configSource = opts.config;
    this.store = opts.store;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = opts.now ?? (() => Date.now());
    this.logger = opts.logger ?? console;
  }

  get config(): LicenseConfig {
    return typeof this.configSource === 'function' ? this.configSource() : this.configSource;
  }

  get mode(): LicenseMode {
    return licenseMode(this.config);
  }

  /** Önbelleği boşaltır (bir sonraki istek lic sunucusuna gider) */
  invalidate(): void {
    this.cached = null;
  }

  /** Güvenli durum; asla throw etmez. */
  async getStatus(force = false): Promise<LicenseStatus> {
    const cfg = this.config;
    if (!cfg.enabled) return this.disabledStatus(cfg);
    const now = this.now();
    if (!force && this.cached && now - this.cached.atMs < cfg.cacheTtlMs) return this.cached.status;
    if (this.inflight) return this.inflight;
    const run = this.compute(cfg)
      .catch((err) => {
        this.logger.warn('[license] beklenmeyen hata', err);
        return this.unreachableOrGrace(cfg, this.currentKey(cfg));
      })
      .then((status) => {
        this.cached = { status, atMs: this.now() };
        return status;
      })
      .finally(() => {
        this.inflight = null;
      });
    this.inflight = run;
    return run;
  }

  /** İstemci IP'sine göre durum (IP kısıtlaması uygulanmış) */
  async statusFor(ip: string | null | undefined, force = false): Promise<LicenseStatus> {
    return applyIpRestriction(await this.getStatus(force), ip);
  }

  /** Kilit ekranından aktivasyon — yalnızca lisans geçersizken */
  async activate(rawKey: unknown, ip?: string | null): Promise<LicenseActionResult> {
    const cfg = this.config;
    if (cfg.enabled) {
      const current = await this.statusFor(ip);
      if (current.reason === 'IP_NOT_ALLOWED') {
        return { ok: false, httpStatus: 403, code: 'IP_NOT_ALLOWED', message: current.message, status: current };
      }
      if (current.valid) {
        return {
          ok: false, httpStatus: 409, code: 'LICENSE_ALREADY_ACTIVE',
          message: 'Lisans zaten aktif.', status: current,
        };
      }
    }
    return this.verifyAndStore(rawKey, ip);
  }

  /** Yönetici ekranından anahtar güncelleme — önce doğrular, geçersizse kaydetmez */
  async updateKey(rawKey: unknown, ip?: string | null): Promise<LicenseActionResult> {
    return this.verifyAndStore(rawKey, ip);
  }

  /** Yönetici görünümü için ek bilgi (anahtar maskeli) */
  async adminInfo(): Promise<
    LicenseStatus & { mode: LicenseMode; keySource: 'db' | 'env' | 'none'; expectedKeyMasked: string | null; lastValidAt: string | null }
  > {
    const status = await this.getStatus();
    const cfg = this.config;
    await this.ensureLoaded();
    const key = this.currentKey(cfg);
    const keySource = this.state.expectedKey ? 'db' : cfg.envExpectedKey ? 'env' : 'none';
    return {
      ...status,
      mode: licenseMode(cfg),
      keySource,
      expectedKeyMasked: key ? maskKey(key) : null,
      lastValidAt: this.state.lastValidAtMs ? new Date(this.state.lastValidAtMs).toISOString() : null,
    };
  }

  /* ---------------- iç işler ---------------- */

  private async verifyAndStore(rawKey: unknown, ip?: string | null): Promise<LicenseActionResult> {
    const cfg = this.config;
    const key = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (!key || key.length > 512) {
      const status = this.makeStatus(cfg, 'NOT_CONFIGURED', null, { message: 'Lisans anahtarı girin.' });
      return { ok: false, httpStatus: 400, code: 'LICENSE_KEY_REQUIRED', message: status.message, status };
    }
    await this.ensureLoaded();
    const pre = this.preflight(cfg, key);
    if (pre) return { ok: false, httpStatus: 400, code: pre.reason, message: pre.message, status: pre };

    let status: LicenseStatus;
    try {
      status = await this.verify(cfg, key);
    } catch (err) {
      if (err instanceof LicenseUnreachableError) {
        const s = this.makeStatus(cfg, 'SERVER_UNREACHABLE', null);
        return { ok: false, httpStatus: 503, code: 'SERVER_UNREACHABLE', message: s.message, status: s };
      }
      this.logger.warn('[license] doğrulama hatası', err);
      const s = this.makeStatus(cfg, 'SERVER_UNREACHABLE', null);
      return { ok: false, httpStatus: 503, code: 'SERVER_UNREACHABLE', message: s.message, status: s };
    }
    if (!status.valid) {
      return { ok: false, httpStatus: 400, code: status.reason, message: status.message, status };
    }
    // Yeni anahtar bu IP'ye izin vermiyorsa kaydetme (kaydedilse kendini kilitlerdi)
    if (cfg.enabled && ip !== undefined) {
      const forIp = applyIpRestriction(status, ip);
      if (!forIp.valid) {
        return { ok: false, httpStatus: 403, code: forIp.reason, message: forIp.message, status: forIp };
      }
    }
    const now = this.now();
    this.state = {
      ...this.state,
      expectedKey: key,
      lastValidAtMs: now,
      lastValidStatus: status,
    };
    await this.persist(true);
    this.cached = { status, atMs: now };
    return { ok: true, status };
  }

  private currentKey(cfg: LicenseConfig): string {
    return (this.state.expectedKey || cfg.envExpectedKey || '').trim();
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) {
      this.loading = this.store
        .load()
        .then((s) => {
          this.state = sanitizeStored(s);
          this.lastPersistMs = this.state.lastValidAtMs ?? 0;
          this.loaded = true;
        })
        .catch((err) => {
          this.logger.warn('[license] kayıtlı lisans durumu okunamadı', err);
        })
        .finally(() => {
          this.loading = null;
        });
    }
    await this.loading;
  }

  private async persist(force: boolean): Promise<void> {
    const now = this.now();
    if (!force && now - this.lastPersistMs < PERSIST_INTERVAL_MS) return;
    this.lastPersistMs = now;
    try {
      await this.store.save({ ...this.state, updatedAt: new Date(now).toISOString() });
    } catch (err) {
      this.logger.warn('[license] lisans durumu kaydedilemedi', err);
    }
  }

  /** Ağ isteği gerektirmeyen eksik yapılandırma kontrolleri */
  private preflight(cfg: LicenseConfig, key: string): LicenseStatus | null {
    if (licenseMode(cfg) === 'none') {
      return this.makeStatus(cfg, 'NOT_CONFIGURED', null, {
        message: 'Lisans sunucusu bağlantı bilgileri tanımlı değil.',
      });
    }
    if (!cfg.domain) {
      return this.makeStatus(cfg, 'NOT_CONFIGURED', null, { message: 'Lisanslı alan adı belirlenemedi.' });
    }
    if (!key) return this.makeStatus(cfg, 'NOT_CONFIGURED', null);
    return null;
  }

  private async compute(cfg: LicenseConfig): Promise<LicenseStatus> {
    await this.ensureLoaded();
    const key = this.currentKey(cfg);
    const pre = this.preflight(cfg, key);
    if (pre) return pre;
    let status: LicenseStatus;
    try {
      status = await this.verify(cfg, key);
    } catch (err) {
      if (err instanceof LicenseUnreachableError) {
        this.logger.warn(`[license] lisans sunucusuna ulaşılamadı: ${err.message}`);
        return this.unreachableOrGrace(cfg, key);
      }
      throw err;
    }
    if (status.valid) {
      this.state = { ...this.state, lastValidAtMs: this.now(), lastValidStatus: status };
      await this.persist(false);
    } else if (this.state.lastValidAtMs || this.state.lastValidStatus) {
      // Kesin geçersiz yanıt: tolerans hakkı kalmaz
      this.state = { ...this.state, lastValidAtMs: undefined, lastValidStatus: null };
      await this.persist(true);
    }
    return status;
  }

  private unreachableOrGrace(cfg: LicenseConfig, key: string): LicenseStatus {
    const last = this.state.lastValidStatus;
    const lastAt = this.state.lastValidAtMs ?? 0;
    const now = this.now();
    if (key && last && lastAt && now - lastAt <= effectiveGraceMs(cfg, last)) {
      const features = sanitizeFeatures(last.features);
      if (features.demo.active && last.expiresAt) {
        const left = daysBetween(istanbulDay(now), last.expiresAt);
        features.demo.remainingDays = left == null ? null : Math.max(0, left);
      }
      return {
        ...last,
        features,
        enabled: true,
        valid: true,
        reason: 'OK',
        message: 'Lisans sunucusuna ulaşılamıyor; son geçerli doğrulamayla tolerans süresinde çalışılıyor.',
        checkedAt: new Date(now).toISOString(),
        graceMode: true,
      };
    }
    return this.makeStatus(cfg, 'SERVER_UNREACHABLE', last ?? null);
  }

  private async verify(cfg: LicenseConfig, key: string): Promise<LicenseStatus> {
    return licenseMode(cfg) === 'A' ? this.verifyModeA(cfg, key) : this.verifyModeB(cfg, key);
  }

  private licOrigin(cfg: LicenseConfig): string {
    try {
      return new URL(cfg.apiUrl).origin;
    } catch {
      return new URL(DEFAULT_LICENSE_API_URL).origin;
    }
  }

  private async loginToken(cfg: LicenseConfig, force: boolean): Promise<string | null> {
    const now = this.now();
    if (!force && this.token && now < this.token.expiresAtMs) return this.token.value;
    const { status, body } = await httpJson(this.fetchImpl, `${this.licOrigin(cfg)}/api/yetki/giris`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ eposta: cfg.authEmail, sifre: cfg.authPassword }),
    });
    const token = body && typeof body.token === 'string' ? body.token : '';
    if (status >= 400 || !body || body.basarili === false || !token) {
      this.token = null;
      return null;
    }
    // Token tam haliyle saklanır (kırpma yok)
    this.token = { value: token, expiresAtMs: now + TOKEN_CACHE_MS };
    return token;
  }

  private async verifyModeA(cfg: LicenseConfig, key: string): Promise<LicenseStatus> {
    let token = await this.loginToken(cfg, false);
    if (!token) return this.makeStatus(cfg, 'API_KEY_INVALID', null);
    const list = async (t: string) =>
      httpJson(this.fetchImpl, `${this.licOrigin(cfg)}/api/lisanslar`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${t}`, Accept: 'application/json' },
      });
    let res = await list(token);
    if (res.status === 401) {
      token = await this.loginToken(cfg, true);
      if (!token) return this.makeStatus(cfg, 'API_KEY_INVALID', null);
      res = await list(token);
    }
    if (res.status === 401) return this.makeStatus(cfg, 'API_KEY_INVALID', null);
    if (res.status === 403) return this.makeStatus(cfg, 'SERVICE_DISABLED', null);
    const veri = res.body?.veri;
    if (!Array.isArray(veri)) {
      if (res.status >= 400) return this.makeStatus(cfg, 'SERVICE_DISABLED', null);
      throw new LicenseUnreachableError('Lisans listesi beklenen biçimde değil');
    }
    const rec = pickRecord(veri, {
      domain: cfg.domain, productId: cfg.productId, packageId: cfg.packageId, expectedKey: key,
    });
    if (!rec) return this.makeStatus(cfg, 'NO_ACTIVE_LICENSE', null);
    const featureMap = await this.templateFeaturesModeA(cfg, token, rec);
    return this.makeStatus(cfg, evaluateRecord(rec, key, istanbulDay(this.now())), rec, {}, featureMap);
  }

  /**
   * Mod A: lisansın sablon_id'si varsa GET /api/sablonlar (5 dk önbellek) → şablonun `ozellikler` listesi.
   * Hata toleranslı: başarısızsa son başarılı liste, o da yoksa boş liste (özellik yok) kullanılır.
   */
  private async templateFeaturesModeA(cfg: LicenseConfig, token: string, rec: Rec): Promise<Map<string, Rec>> {
    const own = pickRaw(rec, ['ozellikler', 'sablon.ozellikler']);
    const sablonId = pickStr(rec, ['sablon_id', 'sablonId', 'sablon.id']);
    if (!sablonId) return normalizeFeatureList(own);
    const list = await this.templateList(cfg, token);
    const tpl = list.find((t) => isRec(t) && String(pickStr(t, ['id', 'sablon_id']) ?? '') === sablonId);
    if (isRec(tpl)) return normalizeFeatureList(pickRaw(tpl, ['ozellikler', 'sablon_verileri']));
    return normalizeFeatureList(own);
  }

  private async templateList(cfg: LicenseConfig, token: string): Promise<unknown[]> {
    const now = this.now();
    if (this.templates && now - this.templates.atMs < TEMPLATE_CACHE_MS) return this.templates.list;
    try {
      const res = await httpJson(this.fetchImpl, `${this.licOrigin(cfg)}/api/sablonlar`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      const veri = res.body?.veri;
      if (res.status < 400 && Array.isArray(veri)) {
        this.templates = { list: veri, atMs: now };
        return veri;
      }
      this.logger.warn(`[license] şablon listesi alınamadı (HTTP ${res.status})`);
    } catch (err) {
      this.logger.warn('[license] şablon listesi alınamadı', err instanceof Error ? err.message : err);
    }
    return this.templates?.list ?? [];
  }

  private async verifyModeB(cfg: LicenseConfig, key: string): Promise<LicenseStatus> {
    const payload: Record<string, string> = { domain: cfg.domain };
    if (cfg.productId) payload.urun_id = cfg.productId;
    if (cfg.packageId) payload.paket_id = cfg.packageId;
    const { status, body } = await httpJson(this.fetchImpl, cfg.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-api-key': cfg.apiKey },
      body: JSON.stringify(payload),
    });
    if (status === 401) return this.makeStatus(cfg, 'API_KEY_INVALID', null);
    const veri = isRec(body?.veri) ? body.veri : null;
    const lisans = veri && isRec(veri.lisans) ? veri.lisans : null;
    const musteri = veri && isRec(veri.musteri) ? veri.musteri : null;
    if (lisans) {
      const rec: Rec = { ...lisans };
      if (musteri && !isRec(rec.musteri)) rec.musteri = musteri;
      let reason = evaluateRecord(rec, key, istanbulDay(this.now()));
      if (reason === 'OK' && body?.erisim_var === false) reason = 'NO_ACTIVE_LICENSE';
      const moduller = parseMaybeJson(rec.moduller);
      const rawFeatures =
        pickRaw(rec, ['ozellikler']) ?? (isRec(moduller) ? pickRaw(moduller, ['sablon_verileri']) : undefined);
      return this.makeStatus(cfg, reason, rec, {}, normalizeFeatureList(rawFeatures));
    }
    if (status === 403) return this.makeStatus(cfg, 'SERVICE_DISABLED', null);
    if (status >= 400 || body?.erisim_var === false || body?.basarili === false) {
      return this.makeStatus(cfg, 'NO_ACTIVE_LICENSE', null);
    }
    throw new LicenseUnreachableError('Lisans yanıtı beklenen biçimde değil');
  }

  private disabledStatus(cfg: LicenseConfig): LicenseStatus {
    return {
      enabled: false,
      valid: true,
      reason: 'OK',
      message: 'Lisans kontrolü kapalı.',
      companyName: null,
      productName: null,
      packageName: null,
      domain: cfg.domain || null,
      startsAt: null,
      expiresAt: null,
      unlimited: false,
      checkedAt: new Date(this.now()).toISOString(),
      graceMode: false,
      features: emptyFeatures(),
    };
  }

  private makeStatus(
    cfg: LicenseConfig,
    reason: LicenseReason,
    source: Rec | LicenseStatus | null,
    extra: { message?: string } = {},
    featureMap: Map<string, Rec> = new Map(),
  ): LicenseStatus {
    const isStatus = Boolean(source && 'reason' in source && 'checkedAt' in source);
    const features = isStatus
      ? sanitizeFeatures((source as LicenseStatus).features)
      : computeFeatures(source as Rec | null, featureMap, istanbulDay(this.now()));
    const info: RecordInfo =
      source && 'reason' in source && 'checkedAt' in source
        ? {
            companyName: (source as LicenseStatus).companyName,
            productName: (source as LicenseStatus).productName,
            packageName: (source as LicenseStatus).packageName,
            domain: (source as LicenseStatus).domain,
            startsAt: (source as LicenseStatus).startsAt,
            expiresAt: (source as LicenseStatus).expiresAt,
            unlimited: (source as LicenseStatus).unlimited,
          }
        : recordInfo(source as Rec | null, cfg.domain);
    return {
      enabled: cfg.enabled,
      valid: reason === 'OK',
      reason,
      message: extra.message ?? LICENSE_MESSAGES[reason],
      ...info,
      checkedAt: new Date(this.now()).toISOString(),
      graceMode: false,
      features,
    };
  }
}

/** Güvenlik şablonunda online doğrulama + periyot varsa tolerans = periyot × 24 saat */
export function effectiveGraceMs(cfg: Pick<LicenseConfig, 'graceMs'>, last: Pick<LicenseStatus, 'features'> | null): number {
  const sec = last?.features?.security;
  if (sec?.enabled && sec.onlineVerification && sec.verificationPeriodDays != null && sec.verificationPeriodDays >= 0) {
    return sec.verificationPeriodDays * 24 * 60 * 60 * 1000;
  }
  return cfg.graceMs;
}

export function maskKey(key: string): string {
  const k = key.trim();
  if (k.length <= 8) return `${k.slice(0, 2)}••••`;
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

function sanitizeStored(raw: StoredLicenseState | null): StoredLicenseState {
  if (!raw || typeof raw !== 'object') return {};
  const out: StoredLicenseState = {};
  if (typeof raw.expectedKey === 'string' && raw.expectedKey.trim()) out.expectedKey = raw.expectedKey.trim();
  if (typeof raw.lastValidAtMs === 'number' && Number.isFinite(raw.lastValidAtMs)) out.lastValidAtMs = raw.lastValidAtMs;
  if (raw.lastValidStatus && typeof raw.lastValidStatus === 'object' && raw.lastValidStatus.reason) {
    out.lastValidStatus = { ...raw.lastValidStatus, features: sanitizeFeatures(raw.lastValidStatus.features) };
  }
  if (typeof raw.updatedAt === 'string') out.updatedAt = raw.updatedAt;
  return out;
}

/* ------------------------------------------------------------------ */
/* Express uyumlu koruma (express tipine bağımlı değil)                */
/* ------------------------------------------------------------------ */

type MiniReq = { path: string; method: string; ip?: string };
type MiniRes = { status(code: number): { json(body: unknown): unknown } };

/**
 * Lisans geçersizse 403 { code: 'LICENSE_INVALID', message, details } döner.
 * `isExempt` true dönen yollar (healthcheck, /public/license, banka geri dönüşleri…) kontrol edilmez.
 */
export function createLicenseGuard(
  manager: LicenseManager,
  isExempt: (req: MiniReq) => boolean,
  getIp: (req: MiniReq) => string | null | undefined = (req) => req.ip,
) {
  return (req: MiniReq, res: MiniRes, next: (err?: unknown) => void): void => {
    if (req.method === 'OPTIONS' || isExempt(req)) return next();
    void manager
      .statusFor(getIp(req))
      .then((status) => {
        if (status.valid) return next();
        res.status(403).json({
          success: false,
          code: 'LICENSE_INVALID',
          message: status.message,
          details: publicLicenseStatus(status),
        });
      })
      .catch(next);
  };
}
