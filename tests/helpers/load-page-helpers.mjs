import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const helperPath = path.resolve(__dirname, "../../extension/page-helpers.js");
const helperSrc = fs.readFileSync(helperPath, "utf8");

export function loadPageHelpers() {
  // Executes the isolated-world IIFE against the current globalThis.window & globalThis.document
  new Function(helperSrc)();
  return globalThis.window?.__agPageHelpers;
}
