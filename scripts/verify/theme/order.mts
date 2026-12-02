// Exact Tailwind v4 cascade order for utility candidates, straight from the real compiler. Two utilities
// setting the same property on one element resolve by this order (later wins) - the codemod uses it to make
// a conditional "active" class win in dark mode exactly when it wins in light mode.
import fs from "fs";
import path from "path";
import { compile } from "tailwindcss";
import { APP } from "./scan.mts";

const TW = path.join(APP, "node_modules/tailwindcss");
const compiler = await compile(
  `@import "tailwindcss/theme.css" layer(theme);\n@import "tailwindcss/utilities.css" layer(utilities);\n@custom-variant dark (&:where(.dark, .dark *));`,
  {
    base: APP,
    loadStylesheet: async (id: string, base: string) => ({ path: id, base, content: fs.readFileSync(path.join(TW, id.replace("tailwindcss/", "")), "utf8") }),
  } as Parameters<typeof compile>[1]
);

const escape = (cls: string) => cls.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
const seen = new Set<string>();
let css = "";
const index = new Map<string, number>();

export function cascadeOrder(classes: string[]): (cls: string) => number {
  const fresh = classes.filter((c) => !seen.has(c));
  if (fresh.length) {
    fresh.forEach((c) => seen.add(c));
    css = compiler.build([...seen]);
    index.clear();
  }
  return (cls: string) => {
    if (!index.has(cls)) {
      const sel = "." + escape(cls);
      let i = css.indexOf(sel), at = -1;
      while (i >= 0) {
        const next = css[i + sel.length];
        if (/[\s{:,]/.test(next) && /[\s,]/.test(css[i - 1] ?? "\n")) { at = i; break; }
        i = css.indexOf(sel, i + 1);
      }
      index.set(cls, at);
    }
    return index.get(cls)!;
  };
}
