// Native form controls must carry an explicit dark-mode text color. Tailwind preflight gives <input>,
// <select> and <textarea> `color: inherit`, and a light-only text utility (`text-gray-900`) sits in
// @layer utilities where no lower-layer fallback can beat it — so every text-bearing control states its
// dark text itself (`dark:text-*`) or uses the `ui-control` recipe.
//
// Classes are followed to where they are written: file-level constants, both branches of a ternary, and
// wrapper components / helpers that forward a `className` prop or parameter (FormattedNumberInput,
// PasswordInput, numInput(...)) — those are checked at every call site instead.
import fs from "fs";
import ts from "typescript";
import type { Edit, Finding } from "./analyze.mts";

const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "range", "color", "file", "hidden", "submit", "button", "reset", "image"]);
const CONTROL_TAGS = new Set(["input", "select", "textarea"]);
// Light text on an always-dark control (sign-in hero, cockpit) is already correct in both themes.
const DARK_TEXT = /(^|[\s"'`{])(dark:text-|ui-control\b|text-(white|slate-(50|100|200)|gray-(50|100|200))(?=[\s"'`}]))/;
export const CONTROL_DARK_TEXT = "dark:text-slate-100";

type Wrapper = { prop: "className" } | { param: number };
type Parsed = { file: string; source: string; sf: ts.SourceFile; consts: Map<string, ts.Expression> };

const isControl = (n: ts.JsxOpeningElement | ts.JsxSelfClosingElement) => {
  if (!CONTROL_TAGS.has(n.tagName.getText())) return false;
  const type = attrOf(n, "type")?.initializer;
  return !(type && ts.isStringLiteral(type) && NON_TEXT_INPUTS.has(type.text));
};
const attrOf = (n: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string) =>
  n.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
const unwrap = (e: ts.Node | undefined) => (e && ts.isJsxExpression(e) ? e.expression : e);

/** First class-list literal reachable without entering a conditional branch (where a base class belongs). */
function baseLiteral(node: ts.Node): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return node;
  if (ts.isConditionalExpression(node)) return null;
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return null;
  }
  let hit: ReturnType<typeof baseLiteral> = null;
  ts.forEachChild(node, (c) => { hit ??= baseLiteral(c); });
  return hit;
}

function parse(file: string): Parsed {
  const source = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const consts = new Map<string, ts.Expression>();
  const collect = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && !ts.isArrowFunction(n.initializer) && !ts.isFunctionExpression(n.initializer)) consts.set(n.name.text, n.initializer);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  return { file, source, sf, consts };
}

/** The function a node sits in, and its name + parameter list. */
function enclosingFn(n: ts.Node): { name: string; params: ts.NodeArray<ts.ParameterDeclaration> } | null {
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return { name: p.name.text, params: p.parameters };
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return { name: p.parent.name.text, params: p.parameters };
  }
  return null;
}

export function checkControls(files: string[], rel: (f: string) => string) {
  const findings: Finding[] = [];
  const edits: Edit[] = [];
  const parsed = files.map(parse);
  const wrappers = new Map<string, Wrapper>();

  type Verdict = "ok" | "missing" | "forwarded";
  const judge = (p: Parsed, expr: ts.Node | undefined, seen = new Set<string>()): Verdict => {
    if (!expr) return "missing";
    if (ts.isParenthesizedExpression(expr)) return judge(p, expr.expression, seen);
    if (ts.isConditionalExpression(expr)) {
      const a = judge(p, expr.whenTrue, seen), b = judge(p, expr.whenFalse, seen);
      return a === "missing" || b === "missing" ? "missing" : a === "forwarded" || b === "forwarded" ? "forwarded" : "ok";
    }
    if (ts.isIdentifier(expr)) {
      const init = p.consts.get(expr.text);
      if (init && !seen.has(expr.text)) return judge(p, init, new Set([...seen, expr.text]));
      return "forwarded";
    }
    if (DARK_TEXT.test(expr.getText())) return "ok";
    let fwd = false;
    expr.forEachChild(function walk(c) {
      if (ts.isIdentifier(c) && !p.consts.has(c.text) && !ts.isPropertyAccessExpression(c.parent)) fwd = true;
      else if (ts.isIdentifier(c) && p.consts.has(c.text) && judge(p, c, seen) === "ok") fwd = true;
      c.forEachChild(walk);
    });
    return fwd ? "forwarded" : "missing";
  };

  const report = (p: Parsed, at: ts.Node, label: string, cls: ts.JsxAttribute | undefined, expr: ts.Node | undefined, constName: string | null, fixedConsts: Set<string>, tagEnd: number) => {
    const line = p.sf.getLineAndCharacterOfPosition(at.getStart()).line + 1;
    const where = { cat: "A-control" as const, file: rel(p.file), line, token: label };
    if (constName && fixedConsts.has(constName)) return;
    if (!cls) {
      findings.push({ ...where, fix: CONTROL_DARK_TEXT, note: "no className: add an explicit dark text color" });
      edits.push({ file: p.file, start: tagEnd, end: tagEnd, text: ` className="${CONTROL_DARK_TEXT}"` });
      return;
    }
    const lit = expr ? baseLiteral(expr) : null;
    if (!lit) { findings.push({ ...where, fix: null, note: "no unconditional class literal; add dark:text-* to every branch" }); return; }
    findings.push({ ...where, fix: CONTROL_DARK_TEXT, note: constName ? `via const ${constName}` : "control without dark:text-*" });
    if (ts.isTemplateExpression(lit)) {
      const pos = lit.head.getStart() + 1;
      edits.push({ file: p.file, start: pos, end: pos, text: `${CONTROL_DARK_TEXT} ` });
    } else {
      const pos = lit.end - 1;
      edits.push({ file: p.file, start: pos, end: pos, text: (/\s|`|"|'/.test(p.source[pos - 1]) ? "" : " ") + CONTROL_DARK_TEXT });
    }
    if (constName) fixedConsts.add(constName);
  };

  // Pass 1: native controls. A className forwarded from a prop/parameter registers its component as a wrapper.
  for (const p of parsed) {
    if (!/<(input|select|textarea)\b/.test(p.source)) continue;
    const fixedConsts = new Set<string>();
    const visit = (n: ts.Node) => {
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && isControl(n)) {
        const cls = attrOf(n, "className");
        let expr = unwrap(cls?.initializer);
        const spread = n.attributes.properties.some((a) => ts.isJsxSpreadAttribute(a));
        const verdict = cls ? judge(p, expr) : spread ? "forwarded" : "missing";
        if (verdict === "forwarded") {
          const fn = enclosingFn(n);
          const id = expr && ts.isIdentifier(expr) ? expr.text : "className";
          if (fn) {
            const idx = fn.params.findIndex((pr) => ts.isIdentifier(pr.name) && pr.name.text === id);
            wrappers.set(fn.name, idx >= 0 && fn.params.length > 1 ? { param: idx } : { prop: "className" });
          }
        } else if (verdict === "missing") {
          let constName: string | null = null;
          if (expr && ts.isIdentifier(expr) && p.consts.has(expr.text)) { constName = expr.text; expr = p.consts.get(expr.text); }
          const type = attrOf(n, "type")?.initializer;
          report(p, n, `<${n.tagName.getText()}${type && ts.isStringLiteral(type) ? ` type="${type.text}"` : ""}>`, cls, expr, constName, fixedConsts, n.tagName.end);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(p.sf);
  }

  /** className carried by a `{...props}` spread whose object literal is visible in the file. */
  const spreadClass = (p: Parsed, n: ts.JsxOpeningElement | ts.JsxSelfClosingElement): ts.Expression | null | undefined => {
    for (const a of n.attributes.properties) {
      if (!ts.isJsxSpreadAttribute(a)) continue;
      const obj = ts.isIdentifier(a.expression) ? p.consts.get(a.expression.text) : a.expression;
      if (!obj || !ts.isObjectLiteralExpression(obj)) return undefined; // opaque spread: can't judge
      const prop = obj.properties.find((pr) => pr.name?.getText() === "className");
      if (prop && ts.isPropertyAssignment(prop)) return prop.initializer;
      if (prop && ts.isShorthandPropertyAssignment(prop)) return prop.name;
    }
    return null;
  };

  // Pass 2: every use of a wrapper is a control.
  for (const p of parsed) {
    const fixedConsts = new Set<string>();
    const visit = (n: ts.Node) => {
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && wrappers.has(n.tagName.getText())) {
        const cls = attrOf(n, "className");
        let expr = unwrap(cls?.initializer);
        const spread = cls ? null : spreadClass(p, n);
        if (spread === undefined) { /* opaque spread */ }
        else if (spread) { if (judge(p, spread) === "missing") findings.push({ cat: "A-control", file: rel(p.file), line: p.sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, token: `<${n.tagName.getText()}>`, fix: null, note: "className in spread props lacks dark:text-*" }); }
        else if ((cls ? judge(p, expr) : "missing") === "missing") {
          let constName: string | null = null;
          if (expr && ts.isIdentifier(expr) && p.consts.has(expr.text)) { constName = expr.text; expr = p.consts.get(expr.text); }
          report(p, n, `<${n.tagName.getText()}>`, cls, expr, constName, fixedConsts, n.tagName.end);
        }
      } else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const w = wrappers.get(n.expression.text);
        if (w && "param" in w) {
          const arg = n.arguments[w.param];
          if (arg && judge(p, arg) === "missing") {
            let expr: ts.Node = arg, constName: string | null = null;
            if (ts.isIdentifier(arg) && p.consts.has(arg.text)) { constName = arg.text; expr = p.consts.get(arg.text)!; }
            report(p, n, `${n.expression.text}(...)`, {} as ts.JsxAttribute, expr, constName, fixedConsts, 0);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(p.sf);
  }
  // Pass 3: inline <style> blocks. A page-level `select { color: #111827 !important }` outranks every utility and
  // every globals.css rule in BOTH themes (the /dashboard GlobalStyles bug), so control paint rules there must be
  // scoped to a theme (`html:not(.dark) …` / `.dark …`) or carry a `/* theme-audit: both-themes */` marker.
  for (const p of parsed) {
    const visit = (n: ts.Node) => {
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.tagName.getText() === "style") {
        const host = ts.isJsxOpeningElement(n) ? n.parent : n;
        const start = host.getStart(), css = p.source.slice(start, host.end);
        let offset = 0;
        for (const rule of css.split("}")) {
          const brace = rule.indexOf("{");
          if (brace > 0) {
            const selector = rule.slice(0, brace).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[\s\S]*(__html:\s*`|>)/, "").trim();
            const body = rule.slice(brace + 1);
            const paintsControl = /(^|[\s,>+~(])(input|select|textarea|option)\b/.test(selector) && /(^|;|\s)(color|background(-color)?|border(-[a-z]+)?-color|border-color|-webkit-text-fill-color)\s*:/.test(body);
            const scoped = selector.split(",").every((sel) => /\.dark\b|:not\(\.dark\)/.test(sel));
            if (paintsControl && !scoped && !/theme-audit:\s*both-themes/.test(rule)) {
              findings.push({ cat: "A-control", file: rel(p.file), line: p.sf.getLineAndCharacterOfPosition(start + offset + brace).line + 1, token: selector.slice(0, 80), fix: null, note: "inline <style> paints form controls in both themes; scope it to html:not(.dark) / .dark" });
            }
          }
          offset += rule.length + 1;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(p.sf);
  }
  return { findings, edits, wrappers: [...wrappers.keys()] };
}
