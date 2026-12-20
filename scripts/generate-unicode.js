import { readFileSync, writeFileSync } from "node:fs";
import { mergeRanges } from "../unicode/ranges.js";

const version = "17.0.0";
const source = `https://www.unicode.org/Public/${version}/ucd/extracted/DerivedGeneralCategory.txt`;
const ucd = readFileSync(0, "utf8");
if (!ucd.startsWith(`# DerivedGeneralCategory-${version}.txt`))
  throw new Error(`Expected ${source} on stdin`);
const ranges = Array.from(
  ucd.matchAll(/^([A-F0-9]+)(?:\.\.([A-F0-9]+))?\s*;\s*[LMNPS][a-z]\b/gm),
  ([, a, b = a]) => [Number.parseInt(a, 16), Number.parseInt(b, 16)],
);
if (!ranges.length) throw new Error("Missing categories");
const data = {
  version,
  sources: [source],
  properties: { Printable: mergeRanges(ranges) },
};
const json = JSON.stringify(data, null, 2).replace(
  /\[\n +([0-9]+),\n +([0-9]+)\n +\]/g,
  "[$1, $2]",
);
writeFileSync(
  new URL("../unicode/properties.json", import.meta.url),
  `${json}\n`,
);
