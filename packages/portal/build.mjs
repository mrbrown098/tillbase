// Copies the page into dist/, which is the folder the shop's app serves (packages/portal/dist, or TILLBASE_PORTAL_DIR).
// No dependencies and no bundler: the page is plain files. Run: node packages/portal/build.mjs
import { cpSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(here, "src"), out, { recursive: true });
console.log(`Portal written to ${out}: ${readdirSync(out).join(", ")}`);
