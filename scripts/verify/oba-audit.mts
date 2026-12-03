// OBA terminology audit: no carrier, broker-dealer, custodian or fund-family names and no restricted incentive
// words anywhere in the repo (source, SQL, types, comments, UI copy, tests, docs).
//
// The restricted list is stored only as salted SHA-256 prefixes so this file never contains the terms itself.
// Every file is tokenized (camelCase / snake_case / punctuation split, lower-cased) and each 1-3 word n-gram is
// checked both space-joined and concatenated, plus common suffix stems, so "fooBar", "foo_bar", "FooBar.com" and
// "Foo Bar" all match. Findings print file:line:column and the term's index, never the term.
//
// Migrations older than this phase are already pushed to the remote database and are immutable (forward-only), so
// they're reported separately as frozen history and don't fail the audit. They double as the detector's negative
// control: the audit fails if the detector finds nothing there either.
//
//   npm run audit:oba
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const TERM_HASHES = [
  "99680cd24cd01f9997adf887", "a405ecc98bbf069d8c38fabf", "071eac80dc29264a4bfaa885", "9f47bd45e271843e6961eff8",
  "8df1d021e42b6792ca541921", "e426cc653e6f39b46722abaa", "61c38a7021b48bb9165e0034", "292ca169fd17a4f397d7c991",
  "0be50b77df02323ae161185b", "3cf22ed2566b45a97547f39e", "bd9c7646da999a90bf61bdbb", "335f55a7b80dda351e1dcab8",
  "ccf66995b18eb373e4650fc0", "5f0d1f75d1b5fa33c25dbbe7", "966f26c321fc88ded846bf7a", "0849aea1303bbb4a45481773",
  "295032377465d5df1ef870cb", "714d8e691aee266e4c6933e2", "016bb801cd5ae0858faf174a", "f66ac9dfb5dce2f7921f914c",
  "871b1058fb4f3016f3d3e159", "4cef11a378efc06ed2bca19b", "a674db83c2fd67e648482e8d", "0533cd1830b8f3434d778e23",
  "a814a4e0df117e12fcabe70d", "eb9b4638bc1bacb4fb5292d2", "1790b5ca3fdb40d6bcf2fce1", "ffee89c740b20c12c325fb77",
  "7f47be27757b38950e4fbdc9", "6009e3f28fcbd159b423cb8a", "56eda03a23fe4deffaee54c5", "936722612565d5cc28489ab3",
  "f1486316b1c7ec2f5905c473", "cdbdebb64a9e01c5a1695460", "9a53715d7dbe632b6dd681d2", "a4da1d079f6322e7043af6f5",
  "e67ac0b4aeb154d83e05455c", "00b0828c368979e8cd573085", "2e777f112f234b8fc3aa2d85", "eef3a5ddbc62877c6efadc31",
  "361925095754853a8ed6b1ed", "81ff9241c20b84f8078d2fb8", "35e3b011b15c0fb3068a550f", "aab9ae8eb81ea2528aacf4b3",
  "711398253f94f28b685cc24a", "ed458ad1eb829f99e5bfdc99", "bcfb1a84b17bfa189b27317e", "2cd731a08886bbfbbe30e1be",
  "bde31d62c40de76247c9aca3", "eb7ec856a91055c00ad0a270",
];
const TERM_INDEX = new Map(TERM_HASHES.map((h, i) => [h, i + 1]));
const hashOf = (s: string) => createHash("sha256").update(`oba:${s}`).digest("hex").slice(0, 24);

/** First migration of this phase; everything before it is pushed history. */
const FIRST_MUTABLE_MIGRATION = "20261203010000";
const TEXT_EXT = /\.(m?[jt]sx?|cjs|sql|md|mdc|json|css|html|ya?ml|txt|toml|example)$/i;
const SKIP = [/^node_modules\//, /^\.next\//, /^\.git\//, /(^|\/)package-lock\.json$/, /\.tsbuildinfo$/];

const SUFFIXES = ["s", "es", "er", "ers", "ing", "ed", "led", "ling", "lers", "ler"];
const stems = (w: string) => {
  const out = new Set([w]);
  for (const s of SUFFIXES) if (w.length > s.length + 2 && w.endsWith(s)) out.add(w.slice(0, -s.length));
  return out;
};

const memo = new Map<string, number | 0>();
function termFor(candidate: string): number {
  let hit = memo.get(candidate);
  if (hit === undefined) {
    hit = TERM_INDEX.get(hashOf(candidate)) ?? 0;
    memo.set(candidate, hit);
  }
  return hit;
}

interface Finding {
  file: string;
  line: number;
  col: number;
  term: number;
}

function scanLine(file: string, lineNo: number, text: string, out: Finding[]) {
  const words: { w: string; col: number }[] = [];
  const re = /[A-Za-z0-9]+/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // split camelCase / PascalCase / digit boundaries inside one identifier
    const parts = m[0].replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(" ");
    let offset = m.index;
    for (const p of parts) {
      words.push({ w: p.toLowerCase(), col: offset + 1 });
      offset += p.length;
    }
  }
  const seen = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    for (let n = 1; n <= 3 && i + n <= words.length; n++) {
      const slice = words.slice(i, i + n).map((x) => x.w);
      const variants = new Set<string>([slice.join(" "), slice.join("")]);
      if (n === 1) for (const s of stems(slice[0])) variants.add(s);
      for (const v of variants) {
        const term = termFor(v);
        if (!term) continue;
        const key = `${words[i].col}:${term}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ file, line: lineNo, col: words[i].col, term });
      }
    }
  }
}

function listFiles(): string[] {
  const raw = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return Array.from(new Set(raw.split("\0").filter(Boolean)))
    .filter((f) => TEXT_EXT.test(f) || /(^|\/)\.env\.example$/.test(f))
    .filter((f) => !SKIP.some((r) => r.test(f)))
    .filter((f) => {
      try {
        return statSync(f).isFile();
      } catch {
        return false;
      }
    });
}

const isFrozenMigration = (f: string) => {
  const m = /^supabase\/migrations\/(\d{14})_/.exec(f);
  return !!m && m[1] < FIRST_MUTABLE_MIGRATION;
};

const files = listFiles();
const findings: Finding[] = [];
const frozen: Finding[] = [];
for (const file of files) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const bucket = isFrozenMigration(file) ? frozen : findings;
  lines.forEach((text, i) => scanLine(file, i + 1, text, bucket));
}

console.log(`OBA audit: scanned ${files.length} files against ${TERM_HASHES.length} restricted terms.`);
const frozenFiles = new Set(frozen.map((f) => f.file));
console.log(`  Frozen (already-pushed) migrations: ${frozen.length} hit(s) in ${frozenFiles.size} file(s), not editable under the forward-only rule.`);
for (const f of frozenFiles) console.log(`    - ${f}`);

let failed = false;
if (findings.length) {
  failed = true;
  console.error(`\n✖ ${findings.length} restricted term(s) found:`);
  for (const f of findings) console.error(`  ${f.file}:${f.line}:${f.col}  restricted term #${f.term}`);
} else {
  console.log("✔ 0 restricted terms in source, SQL migrations of this phase, types, comments, UI copy, tests and docs.");
}
// Negative control: the frozen history is known to contain restricted terms, so a detector that finds nothing
// there is broken (bad tokenizer or hash list) and a clean result above would be meaningless.
if (frozen.length === 0) {
  failed = true;
  console.error("✖ Detector self-check failed: no hits in the frozen migration history (expected > 0).");
} else {
  console.log("✔ Detector self-check: restricted terms are detected (frozen history).");
}
process.exit(failed ? 1 : 0);
