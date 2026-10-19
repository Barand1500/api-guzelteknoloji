/**
 * BIN_Listesi CSV → MySQL (bins). Kayıtlı BIN'ler atlanır.
 * Kullanım (API sunucusunda, .env yanında):  npm run db:import-bins -- /yol/BIN_Listesi.csv
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { adminBulkUpsertTahsilat, adminListTahsilat } from "../src/backend/tahsilatAdminService.js";
import { pool } from "../src/backend/database.js";

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

const file = process.argv[2];
if (!file) throw new Error("CSV yolu verin: npm run db:import-bins -- /yol/BIN_Listesi.csv");

const [, ...lines] = parseCsv(readFileSync(file, "utf8").replace(/^﻿/, ""));
const brandMap: Record<string, string> = { VISA: "Visa", MASTER: "MasterCard" };

const rows = lines
  .map((c) => {
    const bin = (c[2] || "").replace(/\D/g, "").slice(0, 8);
    const kind = (c[9] || "").trim();
    return {
      active: true,
      data: {
        bin,
        bank: (c[1] || "").trim(),
        type: /^debit/i.test(c[6] || "") ? "Banka Kartı" : (c[6] || "").trim(),
        brand: brandMap[(c[3] || "").trim().toUpperCase()] || (c[3] || "").trim(),
        kind: /^evet/i.test(kind) ? "Ticari Kart" : "Bireysel Kart",
        bankCode: (c[0] || "").trim(),
        productClass: (c[4] || "").trim(),
        cardGroup: (c[5] || "").trim(),
        installment: (c[7] || "").trim(),
        reward: (c[8] || "").trim(),
      },
    };
  })
  .filter((r) => r.data.bin.length >= 4);

const before = await adminListTahsilat("bins");
const result = await adminBulkUpsertTahsilat("bins", rows);
console.log(`CSV: ${rows.length} satır · önce ${before.rows.length} kayıt · şimdi ${result.rows.length} kayıt`);
await pool.end();
