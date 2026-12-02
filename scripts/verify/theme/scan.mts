// TypeScript-AST scan of every class-list string literal in app/, components/ and utils/: exact source
// offsets per token, the JSX element it styles, that element's JSX ancestors, whether the literal sits in a
// conditional branch, and whether it's inside a print-only subtree (react-to-print iframes never get .dark).
import fs from "fs";
import path from "path";
import ts from "typescript";
import { CLASSY, parseToken, type Tok } from "./rules.mts";

export type TokenAt = { tok: Tok; start: number; end: number; partial: boolean };
export type Unit = {
  file: string;
  line: number;
  tokens: TokenAt[];
  element: Elem | null;
  ownerName: string | null; // variable / property name when the literal isn't directly in a JSX attribute
  groupStart: number; // literals sharing a className expression share this
  conditional: boolean;
};
export type Elem = { pos: number; tag: string; parent: Elem | null; units: Unit[]; printOnly: boolean; icon: boolean; hasText: boolean; inputType: string | null };
export type FileScan = { file: string; source: string; units: Unit[] };

export const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
const ROOTS = ["app", "components", "utils"];

export function listSourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx|ts)$/.test(e.name) && !e.name.endsWith(".d.ts")) out.push(p);
    }
  };
  for (const r of ROOTS) walk(path.join(APP, r));
  return out.sort();
}

const CLASS_HELPERS = new Set(["cn", "clsx", "classNames", "twMerge", "cx"]);

function groupRoot(node: ts.Node): { root: ts.Node; conditional: boolean } {
  let cur = node, conditional = false;
  for (;;) {
    const p = cur.parent;
    if (!p) break;
    if (ts.isConditionalExpression(p)) { if (p.condition === cur) break; conditional = true; }
    else if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) conditional = true;
      else if (op !== ts.SyntaxKind.PlusToken) break;
    } else if (ts.isCallExpression(p)) {
      const callee = p.expression.getText();
      if (!CLASS_HELPERS.has(callee) && !/\.join$/.test(callee)) break;
    } else if (!(ts.isParenthesizedExpression(p) || ts.isTemplateSpan(p) || ts.isTemplateExpression(p) || ts.isJsxExpression(p) || ts.isArrayLiteralExpression(p) || ts.isAsExpression(p))) break;
    cur = p;
  }
  return { root: cur, conditional };
}

function ownerName(root: ts.Node): string | null {
  const p = root.parent;
  if (!p) return null;
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isJsxAttribute(p) || ts.isParameter(p)) return p.name.getText();
  return null;
}

export function scanFile(file: string): FileScan {
  const source = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const units: Unit[] = [];
  const elems = new Map<number, Elem>();
  // Icon components (graphics: WCAG 1.4.11 asks 3:1, not the 4.5:1 for text).
  const icons = new Set<string>();
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && /lucide-react/.test(st.moduleSpecifier.getText())) {
      const nb = st.importClause?.namedBindings;
      if (nb && ts.isNamedImports(nb)) nb.elements.forEach((e) => icons.add(e.name.text));
    }
  }

  const elemFor = (opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement): Elem => {
    const key = opening.pos;
    const hit = elems.get(key);
    if (hit) return hit;
    const node = ts.isJsxOpeningElement(opening) ? opening.parent : opening;
    let parentEl: Elem | null = null;
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isJsxElement(p)) { parentEl = elemFor(p.openingElement); break; }
      if (ts.isFunctionDeclaration(p) || ts.isSourceFile(p)) break;
    }
    const attrs = opening.attributes.properties;
    const refAttr = attrs.find((a) => ts.isJsxAttribute(a) && a.name.getText() === "ref");
    const cls = attrs.find((a) => ts.isJsxAttribute(a) && a.name.getText() === "className");
    const printRoot = (!!refAttr && /print/i.test(refAttr.getText())) || (!!cls && /\bhidden\b/.test(cls.getText()) && /\bprint:block\b/.test(cls.getText()));
    const tag = opening.tagName.getText();
    const kids = ts.isJsxElement(node) ? node.children : ts.factory.createNodeArray<ts.JsxChild>();
    const isMarkup = (e: ts.Expression | undefined): boolean =>
      !!e && (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e) || (ts.isParenthesizedExpression(e) && isMarkup(e.expression)) ||
        (ts.isBinaryExpression(e) && isMarkup(e.right)) || (ts.isConditionalExpression(e) && (isMarkup(e.whenTrue) || isMarkup(e.whenFalse))) ||
        (ts.isCallExpression(e) && /\.map$/.test(e.expression.getText())));
    const typeAttr = attrs.find((a) => ts.isJsxAttribute(a) && a.name.getText() === "type") as ts.JsxAttribute | undefined;
    const inputType = typeAttr?.initializer && ts.isStringLiteral(typeAttr.initializer) ? typeAttr.initializer.text : null;
    const hasText = kids.some((k) => (ts.isJsxText(k) && k.text.trim() !== "") || (ts.isJsxExpression(k) && !!k.expression && !isMarkup(k.expression)));
    const el: Elem = { pos: key, tag, parent: parentEl, units: [], printOnly: printRoot || !!parentEl?.printOnly, icon: icons.has(tag) || tag === "svg", hasText, inputType };
    elems.set(key, el);
    return el;
  };

  const addUnit = (node: ts.Node, segs: { start: number; end: number; openLeft: boolean; openRight: boolean }[]) => {
    const tokens: TokenAt[] = [];
    for (const s of segs) {
      const text = source.slice(s.start, s.end);
      for (const m of text.matchAll(/\S+/g)) {
        const start = s.start + m.index!, end = start + m[0].length;
        const partial = (s.openLeft && m.index === 0) || (s.openRight && end === s.end);
        tokens.push({ tok: parseToken(m[0]), start, end, partial });
      }
    }
    const whole = tokens.filter((t) => !t.partial);
    if (!whole.length || !whole.every((t) => CLASSY.test(t.tok.raw)) || !tokens.some((t) => t.tok.prop)) return;
    const { root, conditional } = groupRoot(node);
    let element: Elem | null = null;
    for (let p: ts.Node | undefined = root.parent; p; p = p.parent) {
      if (ts.isJsxAttribute(p)) { element = elemFor(p.parent.parent as ts.JsxOpeningElement); break; }
      if (!(ts.isJsxExpression(p))) break;
    }
    const unit: Unit = {
      file, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, tokens, element,
      ownerName: ownerName(root), groupStart: root.getStart(), conditional,
    };
    units.push(unit);
    element?.units.push(unit);
  };

  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      addUnit(node, [{ start: node.getStart() + 1, end: node.end - 1, openLeft: false, openRight: false }]);
    } else if (ts.isTemplateExpression(node)) {
      const segs = [{ start: node.head.getStart() + 1, end: node.head.end - 2, openLeft: false, openRight: true }];
      node.templateSpans.forEach((sp, i) => {
        const last = i === node.templateSpans.length - 1;
        segs.push({ start: sp.literal.getStart() + 1, end: sp.literal.end - (last ? 1 : 2), openLeft: true, openRight: !last });
      });
      addUnit(node, segs);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { file, source, units };
}
