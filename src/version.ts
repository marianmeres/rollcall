/**
 * The package's own version.
 *
 * @module
 */

import { readFileSync } from "node:fs";

// `src/` and `dist/` are both one level below the manifest
const manifest = new URL("../package.json", import.meta.url);

export const VERSION: string = JSON.parse(readFileSync(manifest, "utf8")).version;
