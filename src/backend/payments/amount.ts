/**
 * Bankanın callback'te geri yazdığı tutarı TL'ye çevirir.
 * minor=true: kuruş (tam sayı, ör. Garanti "1050" = 10,50); değilse ondalık ("10.50" / "10,50").
 * Okunamazsa undefined — kontrol atlanır (yanlış ret üretmemek için).
 */
export function parseBankAmount(value: unknown, minor = false): number | undefined {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  if (minor && /^\d+$/.test(text)) return Number(text) / 100;
  const n = Number(text.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** İki tutar kuruş hassasiyetinde eşit mi */
export function sameAmount(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.01;
}
