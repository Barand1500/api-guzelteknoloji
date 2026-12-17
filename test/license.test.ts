import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createLicenseGuard,
  LicenseManager,
  normalizeDomain,
  readLicenseConfig,
  toIstanbulDay,
  type LicenseConfig,
  type LicenseStore,
  type StoredLicenseState,
} from '../src/backend/license/licenseCore.js';

/* ---------------- yardımcılar ---------------- */

const DOMAIN = 'tahsilat.ornek.com';
const KEY = 'GT-AAAA-BBBB-CCCC';
const LONG_TOKEN = `eyJ${'x'.repeat(237)}`; // ~240 karakter

function baseConfig(over: Partial<LicenseConfig> = {}): LicenseConfig {
  return {
    enabled: true,
    apiUrl: 'https://lic.guzelteknoloji.com/api/erisim/paket-kontrol',
    apiKey: '',
    authEmail: '',
    authPassword: '',
    domain: DOMAIN,
    productId: '',
    packageId: '',
    envExpectedKey: KEY,
    cacheTtlMs: 60_000,
    graceMs: 24 * 3600_000,
    ...over,
  };
}
const modeA = (over: Partial<LicenseConfig> = {}) =>
  baseConfig({ authEmail: 'ops@guzelteknoloji.com', authPassword: 'sifre', ...over });
const modeB = (over: Partial<LicenseConfig> = {}) => baseConfig({ apiKey: 'api-key-123', ...over });

class MemoryStore implements LicenseStore {
  state: StoredLicenseState | null = null;
  saves = 0;
  async load() {
    return this.state ? JSON.parse(JSON.stringify(this.state)) : null;
  }
  async save(s: StoredLicenseState) {
    this.saves += 1;
    this.state = JSON.parse(JSON.stringify(s));
  }
}

type Call = { url: string; init?: RequestInit };
type Handler = (call: Call) => Response | Promise<Response>;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fakeFetch(handler: Handler) {
  const calls: Call[] = [];
  const fn = async (url: string, init?: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    return handler(call);
  };
  return { fn, calls };
}

function clock(iso: string) {
  let t = Date.parse(iso);
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const quiet = { warn() {}, info() {} };

function record(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    domain: `https://www.${DOMAIN}/`,
    urun_id: 3,
    paket_id: 7,
    lisans_anahtari: KEY,
    durum: 'aktif',
    suresiz: 0,
    baslangic_tarihi: '2026-01-01',
    bitis_tarihi: '2027-01-01',
    firma_adi: 'Örnek A.Ş.',
    urun_adi: 'AnyPay Tahsilat',
    paket_adi: 'Kurumsal',
    ...over,
  };
}

/** Mod A sunucusu: giriş + liste */
function modeAServer(list: unknown[], opts: { expireFirstToken?: boolean } = {}) {
  let logins = 0;
  return fakeFetch(({ url, init }) => {
    if (url.endsWith('/api/yetki/giris')) {
      logins += 1;
      return json(200, { basarili: true, token: `${LONG_TOKEN}${logins}` });
    }
    if (url.endsWith('/api/lisanslar')) {
      const auth = new Headers(init?.headers).get('authorization') || '';
      if (opts.expireFirstToken && auth === `Bearer ${LONG_TOKEN}1`) return json(401, { basarili: false });
      return json(200, { basarili: true, veri: list });
    }
    return json(404, {});
  });
}

function manager(config: LicenseConfig, f: { fn: (u: string, i?: RequestInit) => Promise<Response> }, store = new MemoryStore(), now = clock('2026-12-17T09:00:00Z').now) {
  return new LicenseManager({ config, store, fetchImpl: f.fn, now, logger: quiet });
}

/* ---------------- yapılandırma ---------------- */

describe('readLicenseConfig', () => {
  it('LICENSE_ENABLED yazılmazsa production → açık, development → kapalı', () => {
    assert.equal(readLicenseConfig({ NODE_ENV: 'production' }).enabled, true);
    assert.equal(readLicenseConfig({ NODE_ENV: 'development' }).enabled, false);
    assert.equal(readLicenseConfig({ NODE_ENV: 'test' }).enabled, false);
    assert.equal(readLicenseConfig({}).enabled, false);
  });
  it('açıkça yazılan değer geçerlidir', () => {
    assert.equal(readLicenseConfig({ NODE_ENV: 'production', LICENSE_ENABLED: 'false' }).enabled, false);
    assert.equal(readLicenseConfig({ NODE_ENV: 'development', LICENSE_ENABLED: 'true' }).enabled, true);
  });
  it('varsayılanlar', () => {
    const c = readLicenseConfig({});
    assert.equal(c.apiUrl, 'https://lic.guzelteknoloji.com/api/erisim/paket-kontrol');
    assert.equal(c.cacheTtlMs, 60_000);
    assert.equal(c.graceMs, 24 * 3600_000);
  });
  it('alan adı: LICENSE_DOMAIN → FRONTEND_URL → CORS_ORIGIN ilk adres → ek yedek', () => {
    assert.equal(readLicenseConfig({ LICENSE_DOMAIN: 'https://www.a.com:8443/x', FRONTEND_URL: 'https://b.com' }).domain, 'a.com');
    assert.equal(readLicenseConfig({ FRONTEND_URL: 'https://www.b.com:3000/' }).domain, 'b.com');
    assert.equal(readLicenseConfig({ CORS_ORIGIN: 'http://www.c.com:5173, https://d.com' }).domain, 'c.com');
    assert.equal(readLicenseConfig({}, { extraDomainFallbacks: ['https://e.com'] }).domain, 'e.com');
  });
  it('normalizeDomain', () => {
    assert.equal(normalizeDomain('HTTPS://WWW.Ornek.com:443/yol?x=1'), 'ornek.com');
    assert.equal(normalizeDomain('ornek.com.'), 'ornek.com');
    assert.equal(normalizeDomain(''), '');
  });
});

describe('Europe/Istanbul tarihleri', () => {
  it('UTC değil İstanbul gününe çevirir', () => {
    assert.equal(toIstanbulDay('2026-12-31T22:30:00Z'), '2027-01-01');
    assert.equal(toIstanbulDay('2026-12-31 23:59:59'), '2026-12-31');
    assert.equal(toIstanbulDay('2026-12-31'), '2026-12-31');
    assert.equal(toIstanbulDay(null), null);
  });
  it('bitiş günü UTC ile hâlâ bugün olsa da İstanbul’da geçmişse EXPIRED', async () => {
    // 2026-12-17T22:00Z = İstanbul 18 Aralık 01:00
    const f = modeAServer([record({ bitis_tarihi: '2026-12-17' })]);
    const s = await manager(modeA(), f, new MemoryStore(), clock('2026-12-17T22:00:00Z').now).getStatus();
    assert.equal(s.reason, 'EXPIRED');
  });
  it('bitiş günü bugünse hâlâ geçerli', async () => {
    const f = modeAServer([record({ bitis_tarihi: '2026-12-17' })]);
    const s = await manager(modeA(), f, new MemoryStore(), clock('2026-12-17T20:00:00Z').now).getStatus();
    assert.equal(s.reason, 'OK');
  });
});

/* ---------------- Mod A ---------------- */

describe('Mod A (e-posta/şifre + /api/lisanslar)', () => {
  it('geçerli lisans → OK ve bilgi kartı alanları', async () => {
    const f = modeAServer([record()]);
    const s = await manager(modeA(), f).getStatus();
    assert.equal(s.valid, true);
    assert.equal(s.reason, 'OK');
    assert.equal(s.companyName, 'Örnek A.Ş.');
    assert.equal(s.productName, 'AnyPay Tahsilat');
    assert.equal(s.packageName, 'Kurumsal');
    assert.equal(s.domain, DOMAIN);
    assert.equal(s.startsAt, '2026-01-01');
    assert.equal(s.expiresAt, '2027-01-01');
    assert.equal(s.unlimited, false);
  });

  it('giriş gövdesi { eposta, sifre }; token kırpılmadan Bearer olarak gider', async () => {
    const f = modeAServer([record()]);
    await manager(modeA(), f).getStatus();
    const login = f.calls.find((c) => c.url.endsWith('/api/yetki/giris'))!;
    assert.deepEqual(JSON.parse(String(login.init?.body)), { eposta: 'ops@guzelteknoloji.com', sifre: 'sifre' });
    const list = f.calls.find((c) => c.url.endsWith('/api/lisanslar'))!;
    const auth = new Headers(list.init?.headers).get('authorization')!;
    assert.equal(auth, `Bearer ${LONG_TOKEN}1`);
    assert.ok(auth.length > 240);
  });

  it('token RAM’de önbelleklenir (zorla yenilemede tekrar giriş yok)', async () => {
    const f = modeAServer([record()]);
    const m = manager(modeA(), f);
    await m.getStatus(true);
    await m.getStatus(true);
    assert.equal(f.calls.filter((c) => c.url.endsWith('/giris')).length, 1);
  });

  it('401 alınırsa bir kez yeniden giriş yapar', async () => {
    const f = modeAServer([record()], { expireFirstToken: true });
    const s = await manager(modeA(), f).getStatus();
    assert.equal(s.reason, 'OK');
    assert.equal(f.calls.filter((c) => c.url.endsWith('/giris')).length, 2);
  });

  it('giriş reddedilirse API_KEY_INVALID', async () => {
    const f = fakeFetch(() => json(401, { basarili: false, mesaj: 'hatalı' }));
    const s = await manager(modeA(), f).getStatus();
    assert.equal(s.reason, 'API_KEY_INVALID');
    assert.equal(s.valid, false);
  });

  const cases: Array<[string, Record<string, unknown>, string]> = [
    ['durduruldu', { durum: 'durduruldu' }, 'PAUSED'],
    ['askida', { durum: 'askida' }, 'SUSPENDED'],
    ['iptal', { durum: 'iptal' }, 'CANCELLED'],
    ['silindi', { durum: 'silindi' }, 'CANCELLED'],
    ['suresi-dolmus', { durum: 'suresi-dolmus' }, 'EXPIRED'],
    ['bitiş geçmiş', { bitis_tarihi: '2026-12-16' }, 'EXPIRED'],
    ['süresiz + bitiş geçmiş', { suresiz: 1, bitis_tarihi: '2020-01-01' }, 'OK'],
    ['başlangıç gelecekte', { baslangic_tarihi: '2027-02-01' }, 'NOT_STARTED'],
    ['anahtar farklı', { lisans_anahtari: 'BASKA-ANAHTAR' }, 'KEY_MISMATCH'],
  ];
  for (const [name, over, reason] of cases) {
    it(`${name} → ${reason}`, async () => {
      const f = modeAServer([record(over)]);
      const s = await manager(modeA(), f).getStatus();
      assert.equal(s.reason, reason);
      assert.equal(s.valid, reason === 'OK');
      // geçersizde de bilgi kartı döner
      assert.equal(s.companyName, 'Örnek A.Ş.');
      assert.equal(s.packageName, 'Kurumsal');
    });
  }

  it('PAUSED mesajı', async () => {
    const s = await manager(modeA(), modeAServer([record({ durum: 'durduruldu' })])).getStatus();
    assert.equal(s.message, 'Lisansınız geçici olarak durdurulmuştur.');
  });

  it('alan adı eşleşen kayıt yoksa NO_ACTIVE_LICENSE', async () => {
    const f = modeAServer([record({ domain: 'baska.com' })]);
    const s = await manager(modeA(), f).getStatus();
    assert.equal(s.reason, 'NO_ACTIVE_LICENSE');
  });

  it('aynı alan adında anahtar eşleşen kayıt öncelikli', async () => {
    const f = modeAServer([
      record({ id: 1, lisans_anahtari: 'ESKI', durum: 'iptal' }),
      record({ id: 2 }),
    ]);
    const s = await manager(modeA(), f).getStatus();
    assert.equal(s.reason, 'OK');
  });

  it('urun_id / paket_id filtresi', async () => {
    const f = modeAServer([record({ urun_id: 99 })]);
    const s = await manager(modeA({ productId: '3' }), f).getStatus();
    assert.equal(s.reason, 'NO_ACTIVE_LICENSE');
    const f2 = modeAServer([record()]);
    const s2 = await manager(modeA({ productId: '3', packageId: '7' }), f2).getStatus();
    assert.equal(s2.reason, 'OK');
  });
});

/* ---------------- Mod B ---------------- */

describe('Mod B (x-api-key + paket-kontrol)', () => {
  const okBody = (lisans: Record<string, unknown> = {}) => ({
    basarili: true,
    erisim_var: true,
    veri: { musteri: { firma_adi: 'Örnek A.Ş.' }, lisans: { ...record(), firma_adi: undefined, ...lisans } },
  });

  it('geçerli → OK; istek gövdesi ve başlıklar doğru', async () => {
    const f = fakeFetch(() => json(200, okBody()));
    const s = await manager(modeB({ productId: '3', packageId: '7' }), f).getStatus();
    assert.equal(s.reason, 'OK');
    assert.equal(s.companyName, 'Örnek A.Ş.');
    const call = f.calls[0]!;
    assert.equal(call.url, 'https://lic.guzelteknoloji.com/api/erisim/paket-kontrol');
    assert.equal(call.init?.method, 'POST');
    assert.equal(new Headers(call.init?.headers).get('x-api-key'), 'api-key-123');
    assert.deepEqual(JSON.parse(String(call.init?.body)), { domain: DOMAIN, urun_id: '3', paket_id: '7' });
  });

  it('anahtar farklı → KEY_MISMATCH', async () => {
    const f = fakeFetch(() => json(200, okBody({ lisans_anahtari: 'X' })));
    assert.equal((await manager(modeB(), f).getStatus()).reason, 'KEY_MISMATCH');
  });

  it('durduruldu / askida / iptal / süresi doldu', async () => {
    for (const [durum, reason] of [
      ['durduruldu', 'PAUSED'],
      ['askida', 'SUSPENDED'],
      ['iptal', 'CANCELLED'],
      ['suresi-dolmus', 'EXPIRED'],
    ] as const) {
      const f = fakeFetch(() => json(200, { ...okBody({ durum }), erisim_var: false }));
      const s = await manager(modeB(), f).getStatus();
      assert.equal(s.reason, reason, durum);
      assert.equal(s.companyName, 'Örnek A.Ş.');
    }
  });

  it('erisim_var=false ve lisans yok → NO_ACTIVE_LICENSE', async () => {
    const f = fakeFetch(() => json(404, { basarili: false, erisim_var: false }));
    assert.equal((await manager(modeB(), f).getStatus()).reason, 'NO_ACTIVE_LICENSE');
  });

  it('401 → API_KEY_INVALID', async () => {
    const f = fakeFetch(() => json(401, { basarili: false }));
    assert.equal((await manager(modeB(), f).getStatus()).reason, 'API_KEY_INVALID');
  });

  it('anahtar yoksa ağ isteği yapmadan NOT_CONFIGURED', async () => {
    const f = fakeFetch(() => json(200, okBody()));
    const s = await manager(modeB({ envExpectedKey: '' }), f).getStatus();
    assert.equal(s.reason, 'NOT_CONFIGURED');
    assert.equal(f.calls.length, 0);
  });

  it('kimlik bilgisi yoksa NOT_CONFIGURED', async () => {
    const f = fakeFetch(() => json(200, okBody()));
    const s = await manager(baseConfig(), f).getStatus();
    assert.equal(s.reason, 'NOT_CONFIGURED');
    assert.equal(f.calls.length, 0);
  });
});

/* ---------------- önbellek ---------------- */

describe('önbellek', () => {
  it('TTL içinde tekrar sorgulamaz, süre dolunca sorgular', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    const f = fakeFetch(() => json(200, { basarili: true, erisim_var: true, veri: { lisans: record() } }));
    const m = manager(modeB(), f, new MemoryStore(), c.now);
    await m.getStatus();
    await m.getStatus();
    assert.equal(f.calls.length, 1);
    c.advance(61_000);
    await m.getStatus();
    assert.equal(f.calls.length, 2);
  });

  it('eşzamanlı istekler tek istekte birleşir', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = fakeFetch(async () => {
      await gate;
      return json(200, { basarili: true, erisim_var: true, veri: { lisans: record() } });
    });
    const m = manager(modeB(), f);
    const all = Promise.all([m.getStatus(), m.getStatus(), m.getStatus()]);
    release();
    const res = await all;
    assert.equal(f.calls.length, 1);
    assert.ok(res.every((s) => s.reason === 'OK'));
  });

  it('LICENSE_ENABLED=false iken hiç sorgulamaz ve geçerli sayar', async () => {
    const f = fakeFetch(() => json(500, {}));
    const s = await manager(modeB({ enabled: false }), f).getStatus();
    assert.equal(s.enabled, false);
    assert.equal(s.valid, true);
    assert.equal(f.calls.length, 0);
  });
});

/* ---------------- tolerans (grace) ---------------- */

describe('tolerans süresi', () => {
  function flaky() {
    let mode: 'ok' | 'down' | 'paused' = 'ok';
    const f = fakeFetch(() => {
      if (mode === 'down') throw new TypeError('fetch failed');
      if (mode === 'paused') return json(200, { basarili: true, erisim_var: false, veri: { lisans: record({ durum: 'durduruldu' }) } });
      return json(200, { basarili: true, erisim_var: true, veri: { lisans: record() } });
    });
    return { f, set: (m: typeof mode) => (mode = m) };
  }

  it('sunucuya ulaşılamazsa son geçerli durumla açık kalır (graceMode)', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    const { f, set } = flaky();
    const m = manager(modeB(), f, new MemoryStore(), c.now);
    assert.equal((await m.getStatus()).reason, 'OK');
    set('down');
    c.advance(2 * 3600_000);
    const s = await m.getStatus();
    assert.equal(s.valid, true);
    assert.equal(s.graceMode, true);
    assert.equal(s.companyName, 'Örnek A.Ş.');
  });

  it('tolerans süresi aşılınca SERVER_UNREACHABLE', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    const { f, set } = flaky();
    const m = manager(modeB(), f, new MemoryStore(), c.now);
    await m.getStatus();
    set('down');
    c.advance(25 * 3600_000);
    const s = await m.getStatus();
    assert.equal(s.valid, false);
    assert.equal(s.reason, 'SERVER_UNREACHABLE');
  });

  it('5xx yanıtı da ulaşılamaz sayılır', async () => {
    const f = fakeFetch(() => json(503, {}));
    const s = await manager(modeB(), f).getStatus();
    assert.equal(s.reason, 'SERVER_UNREACHABLE');
  });

  it('tolerans yeniden başlatmada kaybolmaz (DB’deki son geçerli durum)', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    const store = new MemoryStore();
    const { f, set } = flaky();
    await manager(modeB(), f, store, c.now).getStatus();
    assert.ok(store.state?.lastValidAtMs, 'ilk geçerli kontrol kaydedilmeli');
    set('down');
    c.advance(3600_000);
    const restarted = manager(modeB(), f, store, c.now);
    const s = await restarted.getStatus();
    assert.equal(s.valid, true);
    assert.equal(s.graceMode, true);
  });

  it('durdurulmuş lisansta tolerans uygulanmaz', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    const { f, set } = flaky();
    const m = manager(modeB(), f, new MemoryStore(), c.now);
    await m.getStatus();
    set('paused');
    c.advance(61_000);
    assert.equal((await m.getStatus()).reason, 'PAUSED');
    set('down');
    c.advance(61_000);
    const s = await m.getStatus();
    assert.equal(s.valid, false);
    assert.equal(s.reason, 'SERVER_UNREACHABLE');
  });

  it('son geçerli durum her istekte değil, en fazla 15 dakikada bir yazılır', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    const store = new MemoryStore();
    const { f } = flaky();
    const m = manager(modeB(), f, store, c.now);
    await m.getStatus();
    const first = store.saves;
    for (let i = 0; i < 5; i += 1) {
      c.advance(61_000);
      await m.getStatus();
    }
    assert.equal(store.saves, first);
    c.advance(15 * 60_000);
    await m.getStatus();
    assert.equal(store.saves, first + 1);
  });
});

/* ---------------- aktivasyon / güncelleme ---------------- */

describe('aktivasyon', () => {
  it('lisans zaten aktifse 409 LICENSE_ALREADY_ACTIVE', async () => {
    const f = fakeFetch(() => json(200, { basarili: true, erisim_var: true, veri: { lisans: record() } }));
    const r = await manager(modeB(), f).activate(KEY);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.httpStatus, 409);
      assert.equal(r.code, 'LICENSE_ALREADY_ACTIVE');
    }
  });

  it('geçerli anahtar DB’ye kaydedilir ve panel açılır', async () => {
    const NEW = 'GT-YENI-ANAHTAR';
    const store = new MemoryStore();
    const f = fakeFetch(() => json(200, { basarili: true, erisim_var: true, veri: { lisans: record({ lisans_anahtari: NEW }) } }));
    const m = manager(modeB(), f, store);
    assert.equal((await m.getStatus()).reason, 'KEY_MISMATCH');
    const r = await m.activate(`  ${NEW}  `);
    assert.equal(r.ok, true);
    assert.equal(store.state?.expectedKey, NEW);
    assert.ok(store.state?.lastValidAtMs);
    assert.equal((await m.getStatus()).valid, true);
  });

  it('geçersiz anahtar kaydedilmez', async () => {
    const store = new MemoryStore();
    const f = fakeFetch(() => json(200, { basarili: true, erisim_var: true, veri: { lisans: record() } }));
    const m = manager(modeB({ envExpectedKey: '' }), f, store);
    const r = await m.activate('YANLIS');
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, 'KEY_MISMATCH');
    assert.equal(store.state?.expectedKey, undefined);
  });

  it('boş anahtar reddedilir', async () => {
    const f = fakeFetch(() => json(200, {}));
    const r = await manager(modeB({ envExpectedKey: '' }), f).activate('   ');
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.httpStatus, 400);
    assert.equal(f.calls.length, 0);
  });

  it('DB’deki anahtar .env anahtarından önceliklidir', async () => {
    const store = new MemoryStore();
    store.state = { expectedKey: 'DB-ANAHTAR' };
    const f = fakeFetch(() => json(200, { basarili: true, erisim_var: true, veri: { lisans: record({ lisans_anahtari: 'DB-ANAHTAR' }) } }));
    const s = await manager(modeB(), f, store).getStatus();
    assert.equal(s.reason, 'OK');
  });

  it('yönetici güncellemesi geçersizse eski anahtarı korur', async () => {
    const store = new MemoryStore();
    store.state = { expectedKey: KEY };
    const f = fakeFetch(() => json(200, { basarili: true, erisim_var: true, veri: { lisans: record() } }));
    const m = manager(modeB(), f, store);
    const r = await m.updateKey('BASKA');
    assert.equal(r.ok, false);
    assert.equal(store.state?.expectedKey, KEY);
    const info = await m.adminInfo();
    assert.equal(info.keySource, 'db');
    assert.ok(!JSON.stringify(info).includes(KEY), 'anahtar açık dönmemeli');
  });
});

/* ---------------- koruma middleware ---------------- */

describe('createLicenseGuard', () => {
  function run(guard: ReturnType<typeof createLicenseGuard>, path: string) {
    return new Promise<{ next: boolean; code?: number; body?: any }>((resolve) => {
      const res = {
        status(code: number) {
          return { json: (body: unknown) => resolve({ next: false, code, body }) };
        },
      };
      guard({ path, method: 'GET' }, res, () => resolve({ next: true }));
    });
  }

  it('geçersizken 403 LICENSE_INVALID, muaf yollar geçer', async () => {
    const f = fakeFetch(() => json(200, { basarili: true, erisim_var: false, veri: { lisans: record({ durum: 'askida' }) } }));
    const m = manager(modeB(), f);
    const guard = createLicenseGuard(m, (req) => req.path === '/health');
    const blocked = await run(guard, '/customers');
    assert.equal(blocked.code, 403);
    assert.equal(blocked.body.code, 'LICENSE_INVALID');
    assert.equal(blocked.body.details.reason, 'SUSPENDED');
    assert.equal(blocked.body.details.companyName, 'Örnek A.Ş.');
    assert.equal((await run(guard, '/health')).next, true);
  });

  it('geçerliyken geçer', async () => {
    const f = fakeFetch(() => json(200, { basarili: true, erisim_var: true, veri: { lisans: record() } }));
    const guard = createLicenseGuard(manager(modeB(), f), () => false);
    assert.equal((await run(guard, '/customers')).next, true);
  });
});
