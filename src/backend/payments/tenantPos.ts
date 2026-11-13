import mysql, { type Connection } from "mysql2/promise";
import type { PosCredentials } from "./types.js";
import { listTahsilatResource } from "../tahsilatCatalog.js";
import { looksLikeAkbankV2 } from "./adapters/akbankV2.js";
import { looksLikeGaranti } from "./adapters/garanti.js";
import { looksLikeHalkode } from "./adapters/halkode.js";
import { looksLikeIyzico } from "./adapters/iyzico.js";
import { looksLikePaytr } from "./adapters/paytr.js";
import { looksLikeQnb } from "./adapters/qnb.js";
import { looksLikeTosla } from "./adapters/tosla.js";
import { looksLikeVakifBank } from "./adapters/vakifbank.js";
import { looksLikeYapiKredi } from "./adapters/yapikredi.js";

export type TenantDatabaseConfig = {
  companyId: string;
  companyName: string;
  domain: string;
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
};

export async function openTenantDatabase(config: TenantDatabaseConfig): Promise<Connection> {
  return mysql.createConnection({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    connectTimeout: 8000,
    charset: "utf8mb4",
    multipleStatements: false,
  });
}

const norm = (value: unknown) => String(value || "")
  .toLocaleLowerCase("tr-TR")
  .replace(/ı/g, "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]/g, "");

/**
 * Banka takma adları — BIN kaydındaki yasal ünvan ("YAPI VE KREDİ BANKASI A.Ş.") ile firmadaki kısa ad ("Yapı Kredi")
 * düz metin eşleşmesinde tutmuyor. Yalnızca doğrudan eşleşme bulunamazsa devreye girer.
 * Kelime başına göre eşleşir ("ing" yalnızca "ing ..." sözcüğüne, "marketing"e değil).
 */
const BANK_ALIASES: Array<{ key: string; hints: string[] }> = [
  { key: "akbank", hints: ["akbank"] },
  { key: "garanti", hints: ["garanti"] },
  { key: "isbank", hints: ["isbank", "is bank", "is bankasi"] },
  { key: "yapikredi", hints: ["yapi kredi", "yapikredi", "yapi ve kredi"] },
  { key: "turkiyefinans", hints: ["turkiye finans"] },
  { key: "qnb", hints: ["qnb", "finansbank"] },
  { key: "ziraat", hints: ["ziraat"] },
  { key: "halkbank", hints: ["halk"] },
  { key: "vakifbank", hints: ["vakif"] },
  { key: "denizbank", hints: ["deniz"] },
  { key: "teb", hints: ["teb", "turk ekonomi", "ekonomi bank"] },
  { key: "ing", hints: ["ing"] },
  { key: "hsbc", hints: ["hsbc"] },
  { key: "kuveytturk", hints: ["kuveyt"] },
  { key: "fibabanka", hints: ["fiba"] },
  { key: "odeabank", hints: ["odea"] },
  { key: "sekerbank", hints: ["seker"] },
  { key: "anadolubank", hints: ["anadolu"] },
  { key: "alternatif", hints: ["alternatif"] },
  { key: "albaraka", hints: ["albaraka"] },
  { key: "tosla", hints: ["tosla"] },
];
const words = (value: unknown) => ` ${String(value || "")
  .toLocaleLowerCase("tr-TR")
  .replace(/ı/g, "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, " ").trim()} `;
function bankAliasKey(name: unknown): string | null {
  const text = words(name);
  let best: { key: string; length: number } | null = null;
  for (const alias of BANK_ALIASES) {
    for (const hint of alias.hints) {
      if (text.includes(` ${hint}`) && (!best || hint.length > best.length)) best = { key: alias.key, length: hint.length };
    }
  }
  return best?.key ?? null;
}

type CentralUrls = { gateway3dUrl: string; apiUrl: string; xmlUrl: string; securityTypes: string };
type CentralBank = { name: string; shortName: string; code: string } & CentralUrls;
type CentralVpos = {
  name: string;
  bank: string;
  bankCode: string;
  active: boolean;
} & CentralUrls;

let centralBanksCache: { at: number; rows: CentralBank[] } | null = null;
let centralVposCache: { at: number; rows: CentralVpos[] } | null = null;
const CENTRAL_BANKS_TTL_MS = 30_000;

const catalogText = (v: unknown) => String(v ?? "").trim();

/**
 * Merkez banka kataloğu — geçerli banka listesi + (eski) URL yedekleri.
 * Katalog okunamazsa null: ödeme kesilmesin diye firma verisiyle devam edilir.
 */
async function loadCentralBanks(): Promise<CentralBank[] | null> {
  if (centralBanksCache && Date.now() - centralBanksCache.at < CENTRAL_BANKS_TTL_MS) {
    return centralBanksCache.rows;
  }
  try {
    const { data } = await listTahsilatResource("banks");
    const rows = (data as Record<string, unknown>[]).map((r) => ({
      name: catalogText(r.name),
      shortName: catalogText(r.shortName),
      code: catalogText(r.code),
      gateway3dUrl: catalogText(r.gateway3dsUrl ?? r.gateway3dUrl),
      apiUrl: catalogText(r.apiUrl),
      xmlUrl: catalogText(r.xmlUrl),
      securityTypes: catalogText(r.securityTypes),
    })).filter((r) => r.name || r.shortName);
    centralBanksCache = { at: Date.now(), rows };
    return rows;
  } catch (error) {
    console.warn("[central-payment] banka kataloğu okunamadı; firma banka verisi kullanılıyor", error instanceof Error ? error.message : "");
    return centralBanksCache?.rows ?? null;
  }
}

/** Merkez Sanal Pos — 3DS/API/XML/güvenlik tipleri (öncelikli kaynak) */
async function loadCentralVirtualPos(): Promise<CentralVpos[] | null> {
  if (centralVposCache && Date.now() - centralVposCache.at < CENTRAL_BANKS_TTL_MS) {
    return centralVposCache.rows;
  }
  try {
    const { data } = await listTahsilatResource("virtual-pos");
    const rows = (data as Record<string, unknown>[]).map((r) => ({
      name: catalogText(r.name),
      bank: catalogText(r.bank),
      bankCode: catalogText(r.bankCode),
      active: r.active !== false && r.active !== 0 && r.active !== "0",
      gateway3dUrl: catalogText(r.gateway3dsUrl ?? r.gateway3dUrl),
      apiUrl: catalogText(r.apiUrl),
      xmlUrl: catalogText(r.xmlUrl),
      securityTypes: catalogText(r.securityTypes),
    })).filter((r) => r.name || r.bank);
    centralVposCache = { at: Date.now(), rows };
    return rows;
  } catch (error) {
    console.warn("[central-payment] sanal pos kataloğu okunamadı", error instanceof Error ? error.message : "");
    return centralVposCache?.rows ?? null;
  }
}

function findCentralBank(rows: CentralBank[], ...names: unknown[]): CentralBank | undefined {
  const keys = names.map(norm).filter(Boolean);
  if (!keys.length) return undefined;
  return (
    rows.find((r) => keys.includes(norm(r.name)) || keys.includes(norm(r.shortName))) ||
    rows.find((r) => {
      const n = norm(r.name);
      const s = norm(r.shortName);
      return keys.some((k) => (n && (n.includes(k) || k.includes(n))) || (s && (s.includes(k) || k.includes(s))));
    })
  );
}

/** Önce pos adına, sonra banka kodu/adına göre merkez VPOS URL’lerini bul */
function findCentralVposUrls(
  rows: CentralVpos[],
  opts: { posName: string; bankNames: unknown[]; bankCode?: string },
): CentralUrls | undefined {
  const active = rows.filter((r) => r.active);
  const bankKeys = opts.bankNames.map(norm).filter(Boolean);
  const code = catalogText(opts.bankCode);
  const forBank = active.filter((r) => {
    if (code && r.bankCode && r.bankCode === code) return true;
    const bn = norm(r.bank);
    return Boolean(bn) && bankKeys.some((k) => bn === k || bn.includes(k) || k.includes(bn));
  });
  if (!forBank.length) return undefined;
  const posKey = norm(opts.posName);
  const byName = posKey
    ? forBank.find((r) => {
        const n = norm(r.name);
        return n === posKey || n.includes(posKey) || posKey.includes(n);
      })
    : undefined;
  const hit = byName || forBank.find((r) => r.gateway3dUrl || r.apiUrl || r.xmlUrl || r.securityTypes) || forBank[0];
  if (!hit) return undefined;
  return {
    gateway3dUrl: hit.gateway3dUrl,
    apiUrl: hit.apiUrl,
    xmlUrl: hit.xmlUrl,
    securityTypes: hit.securityTypes,
  };
}

function preferredSecurityType(posType: string, bankTypes: string) {
  const parts = [posType, ...bankTypes.split(/[,;]+/)].map((s) => s.trim()).filter(Boolean);
  const normalized = (value: string) => value.toUpperCase().replace(/[\s-]+/g, "_");
  const preferred = ["3D_PAY", "3DPAY", "3D_PAY_HOSTING", "3D_HOST", "3DHOST", "3D_OOS_PAY", "3D_OOS", "3D_FULL", "3D_HALF", "3D"];
  for (const candidate of preferred) {
    const hit = parts.find((value) => {
      const current = normalized(value);
      return current === candidate || current.replace(/_/g, "") === candidate.replace(/_/g, "");
    });
    if (hit) return hit;
  }
  return parts[0] || "";
}

/**
 * allowUnlisted: callback / iptal-iade — katalogdan sonradan çıkan banka, yoldaki ödemeyi
 * ve geçmiş ödemenin iade/iptalini engellemesin (yeni ödeme başlatmada false).
 */
export async function resolveTenantPos(
  connection: Connection,
  requestedBankName: string,
  opts: { allowUnlisted?: boolean } = {},
) {
  const [bankRows] = await connection.query<any[]>(
    `SELECT id,adi,kisa_adi,guvenlik_tipleri,sanal_pos_3d_url,sanal_pos_api_url,sanal_pos_xml_url
     FROM bankalar WHERE (remove IS NULL OR remove=0)`,
  );
  const wanted = norm(requestedBankName);
  // Aktif sanal POS'u olan bankalar: birden fazla aday kalırsa (örn. "Enpara.com QNB Finansbank" ile "QNB Bank") POS'u olan seçilir
  const [activePosRows] = await connection.query<any[]>(
    "SELECT DISTINCT banka_id FROM sanal_pos_tanimlari WHERE aktif=1 AND (remove IS NULL OR remove=0)",
  );
  const activePosIds = new Set(activePosRows.map((r) => Number(r.banka_id)));
  const preferPos = (list: any[]) => {
    const withPos = list.filter((row) => activePosIds.has(Number(row.id)));
    return withPos.length ? withPos : list;
  };
  const exact = bankRows.filter((row) => norm(row.adi) === wanted || norm(row.kisa_adi) === wanted);
  let matches: any[] = exact;
  if (!matches.length) {
    // Takma ad (ör. "FİNANSBANK A.Ş." ↔ "QNB Bank", "YAPI VE KREDİ BANKASI A.Ş." ↔ "Yapı Kredi") — içinde-geçme aramasından ÖNCE
    const wantedKey = bankAliasKey(requestedBankName);
    if (wantedKey) matches = bankRows.filter((row) => bankAliasKey(row.adi) === wantedKey || bankAliasKey(row.kisa_adi) === wantedKey);
  }
  if (!matches.length) {
    matches = bankRows.filter((row) => {
      const name = norm(row.adi);
      const shortName = norm(row.kisa_adi);
      // Boş ad / kısa ad her şeyi içerir sayılmasın ("".includes → true hatası)
      return Boolean(wanted) && (
        (name && (name.includes(wanted) || wanted.includes(name))) ||
        (shortName && (shortName.includes(wanted) || wanted.includes(shortName)))
      );
    });
  }
  matches = preferPos(matches);
  if (matches.length !== 1) throw new Error(matches.length ? "bank-match-ambiguous" : "bank-match-missing");
  let bank = matches[0];
  const posSql = (extra: string) => `SELECT id,pos_adi,altyapi_kodu,isyeri_no,terminal_safe_id,guvenlik_anahtari,terminal_sifresi${extra},guvenlik_tipi
       FROM sanal_pos_tanimlari
       WHERE banka_id=? AND aktif=1 AND (remove IS NULL OR remove=0)
       ORDER BY varsayilan DESC,id ASC LIMIT 1`;
  const findActivePos = async (bankId: number) => {
    let rows: any[];
    try {
      // iade_sifresi (Garanti PROVRFN) eski firma veritabanlarında olmayabilir → sütunsuz dene
      [rows] = await connection.query<any[]>(posSql(",iade_sifresi"), [bankId]);
    } catch (error) {
      if ((error as { code?: string })?.code !== "ER_BAD_FIELD_ERROR") throw error;
      [rows] = await connection.query<any[]>(posSql(""), [bankId]);
    }
    return rows[0] as Record<string, any> | undefined;
  };
  let pos = await findActivePos(Number(bank.id));
  if (!pos) {
    const [redirects] = await connection.query<any[]>(
      "SELECT yonlenen_banka_id FROM ortak_sanal_pos WHERE banka_id=? AND aktif=1 AND (remove IS NULL OR remove=0) ORDER BY id ASC LIMIT 1",
      [bank.id],
    );
    const redirectId = Number(redirects[0]?.yonlenen_banka_id);
    if (redirectId) {
      const redirected = bankRows.find((row) => Number(row.id) === redirectId);
      if (redirected) {
        const redirectedPos = await findActivePos(redirectId);
        if (redirectedPos) { bank = redirected; pos = redirectedPos; }
      }
    }
  }
  if (!pos) {
    const [defaults] = await connection.query<any[]>(
      `SELECT banka_id FROM sanal_pos_tanimlari
       WHERE aktif=1 AND varsayilan=1 AND (remove IS NULL OR remove=0)
       ORDER BY id ASC LIMIT 1`,
    );
    if (defaults[0]?.banka_id) {
      const defaultBank = bankRows.find((row) => Number(row.id) === Number(defaults[0].banka_id));
      const defaultPos = await findActivePos(Number(defaults[0].banka_id));
      if (defaultBank && defaultPos) { bank = defaultBank; pos = defaultPos; }
    }
  }
  if (!pos) throw new Error("pos-missing");
  // Merkez: önce Sanal Pos URL’leri, yoksa Bankalar (eski), yoksa firma kaydı
  const [centralBanks, centralVpos] = await Promise.all([loadCentralBanks(), loadCentralVirtualPos()]);
  let centralBank: CentralBank | undefined;
  if (centralBanks) {
    centralBank = findCentralBank(centralBanks, bank.adi, bank.kisa_adi);
    if (!centralBank && !opts.allowUnlisted) throw new Error("bank-not-in-catalog");
  }
  const vposUrls = centralVpos
    ? findCentralVposUrls(centralVpos, {
        posName: String(pos.pos_adi || ""),
        bankNames: [bank.adi, bank.kisa_adi, centralBank?.name, centralBank?.shortName],
        bankCode: centralBank?.code,
      })
    : undefined;
  const pickUrl = (...candidates: unknown[]) => {
    for (const c of candidates) {
      const v = String(c || "").trim();
      if (v) return v;
    }
    return "";
  };
  const centralSecurity =
    vposUrls?.securityTypes || centralBank?.securityTypes || String(bank.guvenlik_tipleri || "");

  const credentials: PosCredentials = {
    bankId: Number(bank.id),
    bankName: String(bank.adi || bank.kisa_adi || "Banka"),
    posId: Number(pos.id),
    posName: String(pos.pos_adi || ""),
    infrastructureId: String(pos.altyapi_kodu || ""),
    merchantId: String(pos.isyeri_no || "").trim(),
    terminalSafeId: String(pos.terminal_safe_id || "").trim(),
    securityKey: String(pos.guvenlik_anahtari || "").trim(),
    terminalPassword: String(pos.terminal_sifresi || "").trim(),
    refundPassword: String(pos.iade_sifresi || "").trim(),
    securityType: preferredSecurityType(String(pos.guvenlik_tipi || ""), centralSecurity),
    gateway3dUrl: pickUrl(vposUrls?.gateway3dUrl, centralBank?.gateway3dUrl, bank.sanal_pos_3d_url),
    apiUrl: pickUrl(vposUrls?.apiUrl, centralBank?.apiUrl, bank.sanal_pos_api_url),
    xmlUrl: pickUrl(vposUrls?.xmlUrl, centralBank?.xmlUrl, bank.sanal_pos_xml_url),
  };
  if (!credentials.merchantId || !credentials.securityKey) {
    throw new Error("pos-credentials-incomplete");
  }
  const urlOptional =
    looksLikeTosla(credentials) ||
    looksLikeHalkode(credentials) ||
    looksLikeIyzico(credentials) ||
    looksLikePaytr(credentials);
  if (!credentials.gateway3dUrl && !urlOptional) {
    throw new Error("pos-credentials-incomplete");
  }
  if (looksLikePaytr(credentials) && !credentials.terminalPassword) {
    throw new Error("pos-paytr-salt-missing");
  }
  if ((looksLikeAkbankV2(credentials) || looksLikeVakifBank(credentials)) && !credentials.terminalSafeId) {
    throw new Error("pos-terminal-missing");
  }
  if (looksLikeGaranti(credentials) && (!credentials.terminalSafeId || !credentials.terminalPassword)) {
    throw new Error("pos-garanti-credentials-incomplete");
  }
  if (looksLikeQnb(credentials) && (!credentials.terminalSafeId || !credentials.terminalPassword)) {
    throw new Error("pos-qnb-credentials-incomplete");
  }
  if (looksLikeYapiKredi(credentials) && (!credentials.terminalSafeId || !credentials.terminalPassword)) {
    throw new Error("pos-yapikredi-credentials-incomplete");
  }
  if (looksLikeTosla(credentials) && !credentials.terminalSafeId) {
    throw new Error("pos-tosla-credentials-incomplete");
  }
  return credentials;
}
