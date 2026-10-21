/**
 * Mevcut Bankalar / BIN / Sanal POS / Vergi Daireleri bağlarını doldurur.
 * Kullanım: npm run db:sync-links
 */
import "dotenv/config";
import { initDatabase } from "../src/backend/database.js";
import { ensureAllTahsilatCatalog } from "../src/backend/tahsilatCatalog.js";
import { backfillTahsilatLinks } from "../src/backend/tahsilatLinkBackfill.js";

await initDatabase();
await ensureAllTahsilatCatalog();
const stats = await backfillTahsilatLinks();
console.log("Bağlantı doldurma tamam:", stats);
process.exit(0);
