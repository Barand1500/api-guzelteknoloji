/** Tahsilat menü — sol kategori, sağ üst sekmeler */

export type TahsilatPageId =
  | "ozet"
  | "firmalar"
  | "odeme-bankalar"
  | "odeme-bin"
  | "odeme-sanal-pos"
  | "genel-vergi"
  | "kart-tipler"
  | "kart-turler"
  | "kart-markalar"
  | "cografi-lokasyonlar"
  | "cografi-para"
  | "sistem-sablon";

export type TahsilatNavLeaf = {
  id: TahsilatPageId;
  label: string;
  icon: string;
};

export type TahsilatNavGroup = {
  id: string;
  label: string;
  icon: string;
  children: TahsilatNavLeaf[];
};

export type TahsilatNavItem =
  | ({ kind: "leaf" } & TahsilatNavLeaf)
  | ({ kind: "group" } & TahsilatNavGroup);

export const TAHSILAT_NAV: TahsilatNavItem[] = [
  { kind: "leaf", id: "ozet", label: "Özet", icon: "home" },
  { kind: "leaf", id: "firmalar", label: "Firmalar", icon: "shop" },
  {
    kind: "group",
    id: "odeme",
    label: "Ödeme Altyapısı",
    icon: "pay",
    children: [
      { id: "odeme-bankalar", label: "Bankalar", icon: "building" },
      { id: "odeme-bin", label: "BIN Listesi", icon: "layers" },
      { id: "odeme-sanal-pos", label: "Sanal Pos Tanımları", icon: "server" },
    ],
  },
  {
    kind: "group",
    id: "genel",
    label: "Genel Tanımlar",
    icon: "book",
    children: [
      { id: "genel-vergi", label: "Vergi Daireleri", icon: "building" },
    ],
  },
  {
    kind: "group",
    id: "kart",
    label: "Kart Yönetimi",
    icon: "pay",
    children: [
      { id: "kart-tipler", label: "Kart Tipleri", icon: "layers" },
      { id: "kart-turler", label: "Kart Türleri", icon: "tag" },
      { id: "kart-markalar", label: "Kart Markaları", icon: "shield" },
    ],
  },
  {
    kind: "group",
    id: "cografi",
    label: "Coğrafi Veriler",
    icon: "globe",
    children: [
      { id: "cografi-lokasyonlar", label: "Lokasyonlar", icon: "map" },
      { id: "cografi-para", label: "Para Birimleri", icon: "zap" },
    ],
  },
  {
    kind: "group",
    id: "sistem",
    label: "Sistem",
    icon: "sliders",
    children: [{ id: "sistem-sablon", label: "Şablon Değişkenleri", icon: "code" }],
  },
];

export function tahsilatPageLabel(id: TahsilatPageId): string {
  for (const item of TAHSILAT_NAV) {
    if (item.kind === "leaf" && item.id === id) return item.label;
    if (item.kind === "group") {
      const hit = item.children.find((c) => c.id === id);
      if (hit) return hit.label;
    }
  }
  return id;
}

export function groupIdForPage(id: TahsilatPageId): string | null {
  return groupForPage(id)?.id ?? null;
}

export function groupForPage(id: TahsilatPageId): TahsilatNavGroup | null {
  for (const item of TAHSILAT_NAV) {
    if (item.kind === "group" && item.children.some((c) => c.id === id)) return item;
  }
  return null;
}

/** Kategori tıklanınca: aynı gruptaysa kal, değilse ilk sekme */
export function resolveGroupLanding(group: TahsilatNavGroup, current: TahsilatPageId): TahsilatPageId {
  if (group.children.some((c) => c.id === current)) return current;
  return group.children[0]?.id ?? current;
}

export function isTahsilatPageId(value: string): value is TahsilatPageId {
  return TAHSILAT_NAV.some((item) =>
    item.kind === "leaf" ? item.id === value : item.children.some((c) => c.id === value),
  );
}

/** Eski menü id’leri → güncel sayfalar */
export function normalizeTahsilatPageId(value: string): TahsilatPageId | null {
  if (value === "cografi-iller" || value === "cografi-ilceler") return "cografi-lokasyonlar";
  if (value === "sistem-moduller") return "sistem-sablon";
  return isTahsilatPageId(value) ? value : null;
}
