import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createLicenseGuard,
  emptyFeatures,
  LicenseManager,
  normalizeFeatureList,
  publicLicenseStatus,
  type LicenseConfig,
  type LicenseStore,
  type StoredLicenseState,
} from '../src/backend/license/licenseCore.js';

/* Şablon özellikleri: kullanıcı sayısı, demo süresi, güvenlik */

const DOMAIN = 'tahsilat.ornek.com';
const KEY = 'GT-AAAA-BBBB-CCCC';
const quiet = { warn() {}, info() {} };

function cfg(over: Partial<LicenseConfig> = {}): LicenseConfig {
  return {
    enabled: true,
    apiUrl: 'https://lic.guzelteknoloji.com/api/erisim/paket-kontrol',
    apiKey: '',
    authEmail: 'ops@guzelteknoloji.com',
    authPassword: 'sifre',
    domain: DOMAIN,
    productId: '',
    packageId: '',
    envExpectedKey: KEY,
    cacheTtlMs: 60_000,
    graceMs: 24 * 3600_000,
    ...over,
  };
}
const modeB = (over: Partial<LicenseConfig> = {}) => cfg({ authEmail: '', authPassword: '', apiKey: 'k', ...over });

class MemoryStore implements LicenseStore {
  state: StoredLicenseState | null = null;
  async load() {
    return this.state ? JSON.parse(JSON.stringify(this.state)) : null;
  }
  async save(s: StoredLicenseState) {
    this.state = JSON.parse(JSON.stringify(s));
  }
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function clock(iso: string) {
  let t = Date.parse(iso);
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

function record(over: Record<string, unknown> = {}) {
  return {
    id: 1,
    domain: DOMAIN,
    lisans_anahtari: KEY,
    durum: 'aktif',
    suresiz: 0,
    baslangic_tarihi: '2026-01-01',
    bitis_tarihi: '2027-01-01',
    kullanici_sayisi: 1, // lic her lisansta varsayılan 1 döndürür
    firma_adi: 'Örnek A.Ş.',
    ...over,
  };
}

type Tpl = { id: number; ozellikler: unknown };

/** Mod A sahte sunucu; sablonlar = null → /api/sablonlar 500 döner */
function server(list: unknown[], templates: Tpl[] | null, opts: { down?: () => boolean } = {}) {
  const calls: string[] = [];
  const fn = async (url: string) => {
    calls.push(url);
    if (opts.down?.()) throw new TypeError('fetch failed');
    if (url.endsWith('/api/yetki/giris')) return json(200, { basarili: true, token: 'tok' });
    if (url.endsWith('/api/lisanslar')) return json(200, { basarili: true, veri: list });
    if (url.endsWith('/api/sablonlar')) {
      return templates ? json(200, { basarili: true, veri: templates }) : json(500, {});
    }
    return json(404, {});
  };
  return { fn, calls };
}

function mgr(config: LicenseConfig, fetchImpl: (u: string, i?: RequestInit) => Promise<Response>, now = clock('2026-12-17T09:00:00Z').now, store = new MemoryStore()) {
  return new LicenseManager({ config, store, fetchImpl, now, logger: quiet });
}

const usersTpl = (deger: Record<string, unknown>): Tpl => ({ id: 5, ozellikler: [{ kod: 'kullanici_sayisi', deger }] });

/* ---------------- özellik yokken hiçbir şey değişmez ---------------- */

describe('şablon özelliği yokken normal akış', () => {
  it('sablon_id yok → features boş, lisans geçerli', async () => {
    const s = await mgr(cfg(), server([record()], []).fn).getStatus();
    assert.equal(s.reason, 'OK');
    assert.deepEqual(s.features, emptyFeatures());
  });

  it('lic varsayılan kullanici_sayisi: 1 dönse de şablonda özellik yoksa sınır uygulanmaz', async () => {
    const f = server([record({ sablon_id: 5 })], [{ id: 5, ozellikler: [{ kod: 'raporlar', deger: {} }] }]);
    const s = await mgr(cfg(), f.fn).getStatus();
    assert.equal(s.features.maxUsers, null);
    assert.equal(s.features.demo.active, false);
    assert.equal(s.features.security.enabled, false);
  });

  it('/api/sablonlar hata verirse özellik yok sayılır, lisans yine geçerli', async () => {
    const s = await mgr(cfg(), server([record({ sablon_id: 5 })], null).fn).getStatus();
    assert.equal(s.reason, 'OK');
    assert.equal(s.valid, true);
    assert.deepEqual(s.features, emptyFeatures());
  });

  it('güvenlik yoksa IP kısıtlaması uygulanmaz', async () => {
    const m = mgr(cfg(), server([record({ ip_adresi: '1.1.1.1' })], []).fn);
    assert.equal((await m.statusFor('9.9.9.9')).valid, true);
  });
});

/* ---------------- a) kullanıcı sayısı ---------------- */

describe('kullanıcı sayısı', () => {
  const cases: Array<[string, Record<string, unknown>, Record<string, unknown>, number | null]> = [
    ['lisans 1, şablon max 10 → 10', {}, { min: 1, max: 10 }, 10],
    ['lisans 3 + ek 2 → 5', { kullanici_sayisi: 3, ek_kullanici: 2 }, { min: 1, max: 10 }, 5],
    ['lisans 1 + ek 2 → 3', { ek_kullanici: 2 }, { max: 10 }, 3],
    ['lisans 20, şablon max 10 → 10 (aşmaz)', { kullanici_sayisi: 20 }, { max: 10 }, 10],
    ['lisans 4, şablonda max yok → 4', { kullanici_sayisi: 4 }, { min: 1 }, 4],
    ['lisans 1, şablonda max yok → sınırsız', {}, { min: 1, ek_kullanici_fiyat: 50 }, null],
  ];
  for (const [name, rec, deger, expected] of cases) {
    it(name, async () => {
      const s = await mgr(cfg(), server([record({ sablon_id: 5, ...rec })], [usersTpl(deger)]).fn).getStatus();
      assert.equal(s.features.maxUsers, expected);
    });
  }

  it('minUsers şablondan gelir', async () => {
    const s = await mgr(cfg(), server([record({ sablon_id: 5 })], [usersTpl({ min: 2, max: 10 })]).fn).getStatus();
    assert.equal(s.features.minUsers, 2);
  });

  it('/api/sablonlar 5 dakika önbelleklenir', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    const f = server([record({ sablon_id: 5 })], [usersTpl({ max: 10 })]);
    const m = mgr(cfg(), f.fn, c.now);
    await m.getStatus(true);
    c.advance(2 * 60_000);
    await m.getStatus(true);
    assert.equal(f.calls.filter((u) => u.endsWith('/api/sablonlar')).length, 1);
    c.advance(4 * 60_000);
    await m.getStatus(true);
    assert.equal(f.calls.filter((u) => u.endsWith('/api/sablonlar')).length, 2);
  });

  it('şablon listesi sonradan alınamazsa son başarılı liste kullanılır', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    let fail = false;
    const base = server([record({ sablon_id: 5 })], [usersTpl({ max: 10 })]);
    const fn = async (url: string) => (fail && url.endsWith('/api/sablonlar') ? json(500, {}) : base.fn(url));
    const m = mgr(cfg(), fn, c.now);
    assert.equal((await m.getStatus(true)).features.maxUsers, 10);
    fail = true;
    c.advance(6 * 60_000);
    assert.equal((await m.getStatus(true)).features.maxUsers, 10);
  });

  it('özellik adı farklı yazımlarla da tanınır', () => {
    const map = normalizeFeatureList([{ ad: 'Kullanıcı Sayısı', deger: '{"max":7}' }]);
    assert.deepEqual(map.get('kullanici_sayisi'), { max: 7 });
    const obj = normalizeFeatureList({ guvenlik: { ip_kisitlama: true }, demo_suresi: false });
    assert.ok(obj.has('guvenlik'));
    assert.ok(!obj.has('demo_suresi'));
  });
});

/* ---------------- b) demo ---------------- */

describe('demo süresi', () => {
  it('şablonda demo_suresi + süreli lisans → aktif, kalan gün İstanbul gününe göre', async () => {
    const tpl: Tpl = { id: 5, ozellikler: [{ kod: 'demo_suresi', deger: { gun: 14 } }] };
    // 2026-12-17T22:30Z = İstanbul 18 Aralık → bitiş 27 Aralık'a 9 gün
    const now = clock('2026-12-17T22:30:00Z').now;
    const s = await mgr(cfg(), server([record({ sablon_id: 5, bitis_tarihi: '2026-12-27' })], [tpl]).fn, now).getStatus();
    assert.deepEqual(s.features.demo, { active: true, days: 14, remainingDays: 9 });
  });

  it('süresiz lisansta demo_suresi devreye girmez', async () => {
    const tpl: Tpl = { id: 5, ozellikler: [{ kod: 'demo_suresi', deger: { gun: 14 } }] };
    const s = await mgr(cfg(), server([record({ sablon_id: 5, suresiz: 1 })], [tpl]).fn).getStatus();
    assert.equal(s.features.demo.active, false);
  });

  it('lisans_tipi_adi içinde "Demo" geçiyorsa şablonsuz da aktif; gün = kullanim_gunu', async () => {
    const s = await mgr(cfg(), server([record({ lisans_tipi_adi: 'Demo Lisans', kullanim_gunu: 30, bitis_tarihi: '2026-12-20' })], []).fn).getStatus();
    assert.deepEqual(s.features.demo, { active: true, days: 30, remainingDays: 3 });
  });
});

/* ---------------- c) güvenlik ---------------- */

const secTpl = (deger: Record<string, unknown>): Tpl => ({ id: 5, ozellikler: [{ kod: 'guvenlik', deger }] });

describe('güvenlik — IP kısıtlaması', () => {
  const rec = record({ sablon_id: 5, ip_adresi: '1.2.3.4, 5.6.7.8' });

  it('izinli olmayan IP → IP_NOT_ALLOWED; izinli, ::ffff: önekli ve yerel IP → geçerli', async () => {
    const m = mgr(cfg(), server([rec], [secTpl({ ip_kisitlama: true })]).fn);
    const denied = await m.statusFor('9.9.9.9');
    assert.equal(denied.valid, false);
    assert.equal(denied.reason, 'IP_NOT_ALLOWED');
    assert.equal(denied.message, 'Bu IP adresinden erişime izin verilmiyor.');
    assert.equal((await m.statusFor('5.6.7.8')).valid, true);
    assert.equal((await m.statusFor('::ffff:1.2.3.4')).valid, true);
    assert.equal((await m.statusFor('127.0.0.1')).valid, true);
    assert.equal((await m.statusFor('::1')).valid, true);
  });

  it('ip_adresi boşsa engellemez (fail-safe)', async () => {
    const m = mgr(cfg(), server([record({ sablon_id: 5, ip_adresi: '' })], [secTpl({ ip_kisitlama: true })]).fn);
    assert.equal((await m.statusFor('9.9.9.9')).valid, true);
  });

  it('ip_kisitlama kapalıysa engellemez', async () => {
    const m = mgr(cfg(), server([rec], [secTpl({ ip_kisitlama: false, mac_kontrolu: true, max_cihaz: 3 })]).fn);
    const s = await m.statusFor('9.9.9.9');
    assert.equal(s.valid, true);
    assert.equal(s.features.security.enabled, true);
    assert.equal(s.features.security.macCheck, true);
    assert.equal(s.features.security.maxDevices, 3);
  });

  it('middleware 403 LICENSE_INVALID döner; izinli IP listesi dışarı verilmez', async () => {
    const m = mgr(cfg(), server([rec], [secTpl({ ip_kisitlama: true })]).fn);
    const guard = createLicenseGuard(m, () => false);
    const out = await new Promise<{ code: number; body: any }>((resolve) => {
      guard(
        { path: '/customers', method: 'GET', ip: '9.9.9.9' },
        { status: (code) => ({ json: (body) => resolve({ code, body }) }) },
        () => resolve({ code: 200, body: null }),
      );
    });
    assert.equal(out.code, 403);
    assert.equal(out.body.details.reason, 'IP_NOT_ALLOWED');
    assert.deepEqual(out.body.details.features.security.allowedIps, []);
  });

  it('publicLicenseStatus izinli IP’leri gizler', async () => {
    const s = await mgr(cfg(), server([rec], [secTpl({ ip_kisitlama: true })]).fn).getStatus();
    assert.deepEqual(s.features.security.allowedIps, ['1.2.3.4', '5.6.7.8']);
    assert.deepEqual(publicLicenseStatus(s).features.security.allowedIps, []);
  });

  it('izin verilmeyen IP’den aktivasyon reddedilir ve anahtar kaydedilmez', async () => {
    const store = new MemoryStore();
    const m = mgr(cfg({ envExpectedKey: '' }), server([rec], [secTpl({ ip_kisitlama: true })]).fn, undefined, store);
    const r = await m.activate(KEY, '9.9.9.9');
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.httpStatus, 403);
      assert.equal(r.code, 'IP_NOT_ALLOWED');
    }
    assert.equal(store.state?.expectedKey, undefined);
    assert.equal((await m.activate(KEY, '1.2.3.4')).ok, true);
  });
});

describe('güvenlik — dinamik çevrimdışı tolerans', () => {
  async function scenario(deger: Record<string, unknown>, offlineHours: number) {
    const c = clock('2026-12-17T09:00:00Z');
    let down = false;
    const f = server([record({ sablon_id: 5 })], [secTpl(deger)], { down: () => down });
    const m = mgr(cfg(), f.fn, c.now);
    assert.equal((await m.getStatus()).valid, true);
    down = true;
    c.advance(offlineHours * 3600_000);
    return m.getStatus();
  }

  it('dogrulama_periyot_gun: 3 → 48 saat çevrimdışı hâlâ açık (varsayılan 24 saat aşılsa da)', async () => {
    const s = await scenario({ online_dogrulama: true, dogrulama_periyot_gun: 3 }, 48);
    assert.equal(s.valid, true);
    assert.equal(s.graceMode, true);
  });

  it('dogrulama_periyot_gun: 3 → 73 saat sonra SERVER_UNREACHABLE', async () => {
    const s = await scenario({ online_dogrulama: true, dogrulama_periyot_gun: 3 }, 73);
    assert.equal(s.reason, 'SERVER_UNREACHABLE');
  });

  it('dogrulama_periyot_gun: 0 → hiç tolerans yok', async () => {
    const s = await scenario({ online_dogrulama: true, dogrulama_periyot_gun: 0 }, 1);
    assert.equal(s.reason, 'SERVER_UNREACHABLE');
  });

  it('online_dogrulama kapalıysa varsayılan 24 saat geçerli', async () => {
    assert.equal((await scenario({ online_dogrulama: false, dogrulama_periyot_gun: 3 }, 23)).valid, true);
    assert.equal((await scenario({ online_dogrulama: false, dogrulama_periyot_gun: 3 }, 25)).valid, false);
  });

  it('tolerans modunda IP kısıtlaması sürer', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    let down = false;
    const f = server([record({ sablon_id: 5, ip_adresi: '1.2.3.4' })], [secTpl({ ip_kisitlama: true })], { down: () => down });
    const m = mgr(cfg(), f.fn, c.now);
    await m.getStatus();
    down = true;
    c.advance(2 * 3600_000);
    assert.equal((await m.statusFor('9.9.9.9')).reason, 'IP_NOT_ALLOWED');
    assert.equal((await m.statusFor('1.2.3.4')).graceMode, true);
  });
});

/* ---------------- Mod B ---------------- */

describe('Mod B — lisans.ozellikler / moduller.sablon_verileri', () => {
  it('lisans.ozellikler (dizi)', async () => {
    const lisans = record({ kullanici_sayisi: 3, ozellikler: [{ kod: 'kullanici_sayisi', deger: { max: 10 } }] });
    const fn = async () => json(200, { basarili: true, erisim_var: true, veri: { lisans } });
    const s = await mgr(modeB(), fn).getStatus();
    assert.equal(s.features.maxUsers, 3);
  });

  it('moduller.sablon_verileri (JSON metni, nesne biçimi)', async () => {
    const lisans = record({
      ip_adresi: '1.2.3.4',
      moduller: JSON.stringify({ sablon_verileri: { guvenlik: { ip_kisitlama: true }, demo_suresi: { gun: 7 } } }),
    });
    const fn = async () => json(200, { basarili: true, erisim_var: true, veri: { lisans } });
    const m = mgr(modeB(), fn);
    const s = await m.getStatus();
    assert.equal(s.features.demo.active, true);
    assert.equal(s.features.demo.days, 7);
    assert.equal((await m.statusFor('9.9.9.9')).reason, 'IP_NOT_ALLOWED');
  });

  it('özellik alanı yoksa features boş', async () => {
    const fn = async () => json(200, { basarili: true, erisim_var: true, veri: { lisans: record() } });
    assert.deepEqual((await mgr(modeB(), fn).getStatus()).features, emptyFeatures());
  });
});

describe('eski kayıt uyumluluğu', () => {
  it('features alanı olmayan eski lastValidStatus ile tolerans çalışır', async () => {
    const c = clock('2026-12-17T09:00:00Z');
    const store = new MemoryStore();
    store.state = {
      expectedKey: KEY,
      lastValidAtMs: c.now() - 3600_000,
      lastValidStatus: {
        enabled: true, valid: true, reason: 'OK', message: '', companyName: 'Eski', productName: null,
        packageName: null, domain: DOMAIN, startsAt: null, expiresAt: null, unlimited: true,
        checkedAt: new Date(c.now()).toISOString(), graceMode: false,
      } as never,
    };
    const fn = async () => {
      throw new TypeError('fetch failed');
    };
    const s = await mgr(modeB(), fn, c.now, store).getStatus();
    assert.equal(s.valid, true);
    assert.equal(s.graceMode, true);
    assert.deepEqual(s.features, emptyFeatures());
  });
});
