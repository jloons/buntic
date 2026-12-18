/**
 * Template directive evaluators operating over the unified HTML Mini-AST:
 * - Decision blocks: <if>, <unless>, <match>/<case>/<else>/<none>/<default>
 * - Safe expressions in is="..." and conditional attribute if="..."
 * - Strict typed value & range matchers (string, number, boolean, min, max)
 * - Variable interpolation {{ var ?? "fallback" }} and referenced variable extraction
 */

import { escapeHtml } from "../utils/html.ts";
import { logWarn } from "../utils/logger.ts";
import { BunticTemplateError, findSnippetLocation, formatTemplatePath } from "./errors.ts";
import {
  evaluateExpression,
  evaluateExpressionWithMeta,
  ExpressionSyntaxError,
  extractExpressionIdentifiers,
  getNestedValue,
  isTruthy,
} from "./expressions.ts";
import {
  attrsToRecord,
  findAttr,
  getAttr,
  getNodeSourceSlice,
  mergeClasses,
  parseHtmlAst,
  removeAttr,
  serializeHtmlAst,
  setAttr,
  type ElementNode,
  type TemplateNode,
} from "./html-ast.ts";

export { evaluateExpression, ExpressionSyntaxError, getNestedValue, isTruthy };

export interface DirectiveDiagnosticContext {
  filePath?: string;
  source?: string;
  projectRoot?: string;
}

interface ParsedValueMatchers {
  hasMatcher: boolean;
  stringVal?: string;
  numberVal?: number;
  booleanVal?: boolean;
  minVal?: number;
  maxVal?: number;
}

function buildError(options: {
  message: string;
  hint?: string;
  cause?: unknown;
  snippet: string;
  openTag?: string;
  fallbackHtml: string;
  fallbackOffset?: number;
  diag?: DirectiveDiagnosticContext;
}): BunticTemplateError {
  const { message, hint, cause, snippet, openTag, fallbackHtml, fallbackOffset, diag } = options;
  const location = findSnippetLocation({
    source: diag?.source,
    snippet,
    openTag,
    fallbackHtml,
    fallbackOffset,
    filePath: diag?.filePath,
  });
  return new BunticTemplateError({
    message,
    location,
    projectRoot: diag?.projectRoot,
    cause,
    hint,
  });
}

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseAndValidateMatchers(
  attrs: Record<string, string>,
  node: ElementNode,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): ParsedValueMatchers {
  const hasString = "string" in attrs;
  const hasNumber = "number" in attrs;
  const hasBoolean = "boolean" in attrs;
  const hasMin = "min" in attrs;
  const hasMax = "max" in attrs;
  const hasRange = hasMin || hasMax;

  const activeCategories = [hasString, hasNumber, hasBoolean, hasRange].filter(Boolean).length;
  if (activeCategories === 0) {
    return { hasMatcher: false };
  }

  const { snippet, openTag } = getNodeSourceSlice(fallbackHtml, node);

  if (activeCategories > 1) {
    throw buildError({
      message: `[Buntic] Conflicting value matcher attributes on <${node.tagLower}>.`,
      hint: `Use a single matcher type ("string", "number", "boolean") or a numeric range ("min" / "max"), not a mix of incompatible attributes.`,
      snippet,
      openTag,
      fallbackHtml,
      fallbackOffset: node.start,
      diag,
    });
  }

  if (hasString) {
    return { hasMatcher: true, stringVal: attrs.string };
  }

  if (hasNumber) {
    const parsed = parseFiniteNumber(attrs.number);
    if (parsed === null) {
      throw buildError({
        message: `[Buntic] Invalid numeric literal "${attrs.number}" in number="..." attribute on <${node.tagLower}>.`,
        hint: `The "number" attribute expects a finite numeric literal (e.g. number="0" or number="42"). To compare against another variable, use an expression in is="..." (e.g. is="age === config.target").`,
        snippet,
        openTag,
        fallbackHtml,
        fallbackOffset: node.start,
        diag,
      });
    }
    return { hasMatcher: true, numberVal: parsed };
  }

  if (hasBoolean) {
    const raw = attrs.boolean.trim();
    if (raw !== "true" && raw !== "false") {
      throw buildError({
        message: `[Buntic] Invalid boolean literal "${attrs.boolean}" in boolean="..." attribute on <${node.tagLower}>.`,
        hint: `The "boolean" attribute only accepts "true" or "false".`,
        snippet,
        openTag,
        fallbackHtml,
        fallbackOffset: node.start,
        diag,
      });
    }
    return { hasMatcher: true, booleanVal: raw === "true" };
  }

  let minVal: number | undefined;
  let maxVal: number | undefined;

  if (hasMin) {
    const parsed = parseFiniteNumber(attrs.min);
    if (parsed === null) {
      throw buildError({
        message: `[Buntic] Invalid numeric literal "${attrs.min}" in min="..." attribute on <${node.tagLower}>.`,
        hint: `The "min" attribute expects a finite numeric literal (e.g. min="18"). To compare against another variable, use is="age >= config.minAge".`,
        snippet,
        openTag,
        fallbackHtml,
        fallbackOffset: node.start,
        diag,
      });
    }
    minVal = parsed;
  }

  if (hasMax) {
    const parsed = parseFiniteNumber(attrs.max);
    if (parsed === null) {
      throw buildError({
        message: `[Buntic] Invalid numeric literal "${attrs.max}" in max="..." attribute on <${node.tagLower}>.`,
        hint: `The "max" attribute expects a finite numeric literal (e.g. max="30"). To compare against another variable, use is="age <= config.maxAge".`,
        snippet,
        openTag,
        fallbackHtml,
        fallbackOffset: node.start,
        diag,
      });
    }
    maxVal = parsed;
  }

  if (minVal !== undefined && maxVal !== undefined && minVal > maxVal) {
    throw buildError({
      message: `[Buntic] Invalid range on <${node.tagLower}>: min="${minVal}" cannot be greater than max="${maxVal}".`,
      hint: `Ensure min <= max (e.g. min="${maxVal}" max="${minVal}").`,
      snippet,
      openTag,
      fallbackHtml,
      fallbackOffset: node.start,
      diag,
    });
  }

  return { hasMatcher: true, minVal, maxVal };
}

function matchesValue(val: unknown, matchers: ParsedValueMatchers): boolean {
  if (matchers.stringVal !== undefined) {
    return typeof val === "string" && val === matchers.stringVal;
  }
  if (matchers.numberVal !== undefined) {
    return typeof val === "number" && !Number.isNaN(val) && val === matchers.numberVal;
  }
  if (matchers.booleanVal !== undefined) {
    return typeof val === "boolean" && val === matchers.booleanVal;
  }
  if (matchers.minVal !== undefined || matchers.maxVal !== undefined) {
    if (typeof val !== "number" || Number.isNaN(val)) {
      return false;
    }
    if (matchers.minVal !== undefined && val < matchers.minVal) return false;
    if (matchers.maxVal !== undefined && val > matchers.maxVal) return false;
    return true;
  }
  return false;
}

function evalDirectiveExpr(
  expr: string,
  context: Record<string, unknown>,
  node: ElementNode,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): unknown {
  try {
    return evaluateExpression(expr, context);
  } catch (err: unknown) {
    const hint = err instanceof ExpressionSyntaxError ? err.hint : undefined;
    const { snippet, openTag } = getNodeSourceSlice(fallbackHtml, node);
    throw buildError({
      message: `[Buntic] Invalid condition expression "${expr}".`,
      cause: err,
      hint:
        hint ||
        `Check expression syntax (supported: paths like "a.b", literals, !, ===, !==, ==, !=, <, <=, >, >=, &&, ||, parentheses).`,
      snippet,
      openTag,
      fallbackHtml,
      fallbackOffset: node.start,
      diag,
    });
  }
}

/**
 * Trims leading and trailing whitespace-only text edges from a branch's child node list.
 */
export function trimBranchNodes(nodes: TemplateNode[]): TemplateNode[] {
  const result = nodes.map((n) => (n.type === "text" ? { ...n } : n));

  while (result.length > 0 && result[0].type === "text") {
    const trimmed = result[0].value.trimStart();
    if (trimmed === "") {
      result.shift();
    } else {
      result[0].value = trimmed;
      break;
    }
  }

  while (result.length > 0 && result[result.length - 1].type === "text") {
    const last = result[result.length - 1] as { type: "text"; value: string; start: number; end: number };
    const trimmed = last.value.trimEnd();
    if (trimmed === "") {
      result.pop();
    } else {
      last.value = trimmed;
      break;
    }
  }

  return result;
}

/**
 * Evaluates a conditional `if="..."` attribute on an ElementNode.
 * Removes the `if` attribute when kept. Returns `false` if the element should be omitted.
 */
export function evaluateConditionalAttr(
  node: ElementNode,
  context: Record<string, unknown>,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): boolean {
  const ifAttr = findAttr(node, "if");
  if (!ifAttr) return true;

  const expr = ifAttr.value.trim();
  const val = evalDirectiveExpr(expr, context, node, fallbackHtml, diag);
  removeAttr(node, "if");
  return isTruthy(val);
}

export const INTERNAL_CLASS_MARKER_TAG = "__buntic_class__";

function evaluateIfBranchNodes(
  node: ElementNode,
  attrs: Record<string, string>,
  context: Record<string, unknown>,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): TemplateNode[] {
  const matchers = parseAndValidateMatchers(attrs, node, fallbackHtml, diag);
  const val = evalDirectiveExpr(attrs.is, context, node, fallbackHtml, diag);
  const passed = matchers.hasMatcher ? matchesValue(val, matchers) : isTruthy(val);

  const bodyNodes: TemplateNode[] = [];
  let elseNode: ElementNode | undefined;
  for (const child of node.children) {
    if (child.type === "element" && child.tagLower === "else" && !elseNode) {
      elseNode = child;
    } else {
      bodyNodes.push(child);
    }
  }

  return passed
    ? trimBranchNodes(bodyNodes)
    : elseNode
      ? trimBranchNodes(elseNode.children)
      : [];
}

function evaluateMatchBranchNodes(
  node: ElementNode,
  attrs: Record<string, string>,
  context: Record<string, unknown>,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): TemplateNode[] {
  const cases: Array<{ node: ElementNode; matchers: ParsedValueMatchers }> = [];
  let elseNode: ElementNode | undefined;
  let noneNode: ElementNode | undefined;
  let defaultNode: ElementNode | undefined;

  // Validate all direct <case> directives upfront so template errors are always caught
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagLower === "case") {
      const caseAttrs = attrsToRecord(child, "");
      const matchers = parseAndValidateMatchers(caseAttrs, child, fallbackHtml, diag);
      if (!matchers.hasMatcher) {
        const caseSlice = getNodeSourceSlice(fallbackHtml, child);
        throw buildError({
          message: `[Buntic] <case> tag inside <${node.tagLower}> requires a value matcher attribute.`,
          hint: `Specify one of: string="...", number="...", boolean="true|false", or min="..." / max="...".`,
          snippet: caseSlice.snippet,
          openTag: caseSlice.openTag,
          fallbackHtml,
          fallbackOffset: child.start,
          diag,
        });
      }
      cases.push({ node: child, matchers });
    } else if (child.tagLower === "else" && !elseNode) {
      elseNode = child;
    } else if (child.tagLower === "none" && !noneNode) {
      noneNode = child;
    } else if (child.tagLower === "default" && !defaultNode) {
      defaultNode = child;
    }
  }

  const val = evalDirectiveExpr(attrs.is, context, node, fallbackHtml, diag);

  if (val === undefined || val === null) {
    const fallback = elseNode ?? defaultNode;
    return fallback ? trimBranchNodes(fallback.children) : [];
  }

  for (const c of cases) {
    if (matchesValue(val, c.matchers)) {
      return trimBranchNodes(c.node.children);
    }
  }

  const fallback = noneNode ?? defaultNode;
  return fallback ? trimBranchNodes(fallback.children) : [];
}

/**
 * Evaluates a decision block ElementNode (`<if>`, `<unless>`, `<match>`) and returns
 * the winning branch's child nodes (not yet recursively evaluated).
 */
export function evaluateDecisionElement(
  node: ElementNode,
  context: Record<string, unknown>,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): TemplateNode[] {
  const attrs = attrsToRecord(node, "");
  const { snippet, openTag } = getNodeSourceSlice(fallbackHtml, node);

  if (!attrs.is || !attrs.is.trim()) {
    throw buildError({
      message: `[Buntic] <${node.tagLower}> tag requires an "is" attribute.`,
      hint: `Example: <${node.tagLower} is="condition">...</${node.tagLower}>.`,
      snippet,
      openTag,
      fallbackHtml,
      fallbackOffset: node.start,
      diag,
    });
  }

  if (node.tagLower === "if") {
    return evaluateIfBranchNodes(node, attrs, context, fallbackHtml, diag);
  }

  if (node.tagLower === "unless") {
    const matchers = parseAndValidateMatchers(attrs, node, fallbackHtml, diag);
    const val = evalDirectiveExpr(attrs.is, context, node, fallbackHtml, diag);
    const condition = matchers.hasMatcher ? matchesValue(val, matchers) : isTruthy(val);
    return !condition ? trimBranchNodes(node.children) : [];
  }

  // <match is="...">
  return evaluateMatchBranchNodes(node, attrs, context, fallbackHtml, diag);
}

/**
 * Evaluates a `<class is="...">` directive element (supporting both `<match>`-style
 * `<case>` branches and boolean `<if>`-style shorthand) and returns its winning nodes.
 */
export function evaluateClassDecisionNodes(
  node: ElementNode,
  context: Record<string, unknown>,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): TemplateNode[] {
  const attrs = attrsToRecord(node, "");
  const { snippet, openTag } = getNodeSourceSlice(fallbackHtml, node);

  if (!attrs.is || !attrs.is.trim()) {
    throw buildError({
      message: `[Buntic] <class> tag requires an "is" attribute.`,
      hint: `Example: <class is="active">success<else>error</else></class> or <class is="status"><case string="ok">success</case></class>.`,
      snippet,
      openTag,
      fallbackHtml,
      fallbackOffset: node.start,
      diag,
    });
  }

  const hasMatchBranches = node.children.some(
    (child) =>
      child.type === "element" &&
      (child.tagLower === "case" || child.tagLower === "none" || child.tagLower === "default")
  );

  if (hasMatchBranches) {
    return evaluateMatchBranchNodes(node, attrs, context, fallbackHtml, diag);
  }

  return evaluateIfBranchNodes(node, attrs, context, fallbackHtml, diag);
}

export function extractClassTokensFromNodes(
  nodes: TemplateNode[],
  originNode: ElementNode,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): string {
  const parts: string[] = [];

  for (const child of nodes) {
    if (child.type === "comment") continue;
    if (child.type === "text") {
      const cleaned = child.value.trim();
      if (cleaned) parts.push(cleaned);
      continue;
    }
    if (child.type === "element") {
      const { snippet, openTag } = getNodeSourceSlice(fallbackHtml, originNode);
      throw buildError({
        message: `[Buntic] <class> can only produce class name text, found <${child.tag}>.`,
        hint: `Place class names directly inside <class>, <case>, <else>, <none>, or <default> without HTML element tags.`,
        snippet,
        openTag,
        fallbackHtml,
        fallbackOffset: originNode.start,
        diag,
      });
    }
  }

  return mergeClasses(undefined, parts.join(" "));
}

export function createClassMarkerNode(originNode: ElementNode, classTokens: string): ElementNode {
  return {
    type: "element",
    tag: INTERNAL_CLASS_MARKER_TAG,
    tagLower: INTERNAL_CLASS_MARKER_TAG,
    attrs: [{ name: "value", value: classTokens, hasValue: true, quote: '"' }],
    selfClosing: true,
    isVoid: false,
    children: [],
    start: originNode.start,
    openTagEnd: originNode.openTagEnd,
    end: originNode.end,
    openTagRaw: originNode.openTagRaw,
  };
}

/**
 * Extracts and removes direct `__buntic_class__` marker nodes from `nodes`, returning the
 * combined class tokens and remaining nodes (cleaning redundant blank lines around removed markers).
 */
export function extractClassMarkers(nodes: TemplateNode[]): {
  classTokens: string;
  remainingNodes: TemplateNode[];
} {
  let hasMarker = false;
  for (const n of nodes) {
    if (n.type === "element" && n.tagLower === INTERNAL_CLASS_MARKER_TAG) {
      hasMarker = true;
      break;
    }
  }
  if (!hasMarker) {
    return { classTokens: "", remainingNodes: nodes };
  }

  const collected: string[] = [];
  const remaining: TemplateNode[] = [];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.type === "element" && node.tagLower === INTERNAL_CLASS_MARKER_TAG) {
      const val = getAttr(node, "value");
      if (val) collected.push(val);

      // Collapse redundant whitespace-only line left behind by a standalone <class> tag
      const prev = remaining.length > 0 ? remaining[remaining.length - 1] : undefined;
      const next = i + 1 < nodes.length ? nodes[i + 1] : undefined;
      if (
        prev?.type === "text" &&
        /^[ \t]*\r?\n[ \t]*$/.test(prev.value) &&
        next?.type === "text" &&
        /^\r?\n/.test(next.value)
      ) {
        remaining.pop();
      } else if (
        prev?.type === "text" &&
        /\r?\n[ \t]*$/.test(prev.value) &&
        next?.type === "text" &&
        /^[ \t]*\r?\n/.test(next.value)
      ) {
        prev.value = prev.value.replace(/\r?\n[ \t]*$/, "");
      }
      continue;
    }
    remaining.push(node);
  }

  return {
    classTokens: mergeClasses(undefined, collected.join(" ")),
    remainingNodes: remaining,
  };
}

export function assertNoStrayClassMarkers(
  nodes: TemplateNode[],
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext
): void {
  for (const node of nodes) {
    if (node.type === "element" && node.tagLower === INTERNAL_CLASS_MARKER_TAG) {
      const { snippet, openTag } = getNodeSourceSlice(fallbackHtml, node);
      throw buildError({
        message: `[Buntic] <class> tag must be placed inside a parent HTML element or <component>.`,
        hint: `Move <class is="..."> inside the element or <component> whose class attribute you want to extend.`,
        snippet: snippet.replace(INTERNAL_CLASS_MARKER_TAG, "class"),
        openTag: openTag.replace(INTERNAL_CLASS_MARKER_TAG, "class"),
        fallbackHtml,
        fallbackOffset: node.start,
        diag,
      });
    }
  }
}

/**
 * Resolves all decision blocks (`<if>`, `<unless>`, `<match>`, `<class>`) and conditional
 * `if="..."` attributes across an AST node array.
 */
export function resolveConditionalsNodes(
  nodes: TemplateNode[],
  context: Record<string, unknown>,
  fallbackHtml: string,
  diag?: DirectiveDiagnosticContext,
  isRootLevel = false
): TemplateNode[] {
  const output: TemplateNode[] = [];

  for (const node of nodes) {
    if (node.type !== "element") {
      output.push(node);
      continue;
    }

    if (node.tagLower === "if" || node.tagLower === "unless" || node.tagLower === "match") {
      const chosen = evaluateDecisionElement(node, context, fallbackHtml, diag);
      if (chosen.length > 0) {
        output.push(...resolveConditionalsNodes(chosen, context, fallbackHtml, diag, false));
      }
      continue;
    }

    if (node.tagLower === "class") {
      const chosen = evaluateClassDecisionNodes(node, context, fallbackHtml, diag);
      if (chosen.length > 0) {
        const resolvedChosen = resolveConditionalsNodes(chosen, context, fallbackHtml, diag, false);
        const interpolatedChosen = resolvedChosen.map((n) =>
          n.type === "text" ? { ...n, value: interpolateTemplate(n.value, context, { diag }) } : n
        );
        const tokens = extractClassTokensFromNodes(interpolatedChosen, node, fallbackHtml, diag);
        if (tokens) {
          output.push(createClassMarkerNode(node, tokens));
        }
      }
      continue;
    }

    if (!evaluateConditionalAttr(node, context, fallbackHtml, diag)) {
      continue;
    }

    if (node.children.length > 0) {
      const resolvedChildren = resolveConditionalsNodes(node.children, context, fallbackHtml, diag, false);
      const { classTokens, remainingNodes } = extractClassMarkers(resolvedChildren);
      if (classTokens) {
        const merged = mergeClasses(getAttr(node, "class"), classTokens);
        if (merged) setAttr(node, "class", merged);
      }
      node.children = remainingNodes;
    }
    output.push(node);
  }

  if (isRootLevel) {
    assertNoStrayClassMarkers(output, fallbackHtml, diag);
  }

  return output;
}

/**
 * Resolves all decision directives in `html` using the unified balanced HTML AST.
 */
export function resolveConditionals(
  html: string,
  context: Record<string, unknown>,
  diag?: DirectiveDiagnosticContext
): string {
  const ast = parseHtmlAst(html);
  const resolved = resolveConditionalsNodes(ast, context, html, diag, true);
  return serializeHtmlAst(resolved);
}

export interface InterpolateOptions {
  diag?: DirectiveDiagnosticContext;
  ignoreSyntaxErrors?: boolean;
  escapeHtml?: boolean;
}

interface MustacheSpan {
  start: number;
  end: number;
  raw: string;
  expr: string;
  isRaw: boolean;
}

const BARE_PATH_REGEX = /^[a-zA-Z0-9_.-]+$/;
const SIMPLE_EXPR_PATH_REGEX = /^[a-zA-Z_$][a-zA-Z0-9_$.]*$/;

function findMustacheSpans(input: string): MustacheSpan[] {
  const spans: MustacheSpan[] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    const openIdx = input.indexOf("{{", i);
    if (openIdx === -1) break;

    const isRaw = input[openIdx + 2] === "{";
    let j = openIdx + (isRaw ? 3 : 2);
    let quote: string | null = null;
    let closeIdx = -1;

    while (j < len) {
      const ch = input[j];
      if (quote) {
        if (ch === "\\" && j + 1 < len) {
          j += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
        j++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        j++;
        continue;
      }
      if (isRaw) {
        if (ch === "}" && input[j + 1] === "}" && input[j + 2] === "}") {
          closeIdx = j;
          break;
        }
      } else if (ch === "}" && input[j + 1] === "}") {
        closeIdx = j;
        break;
      }
      j++;
    }

    if (closeIdx === -1) {
      i = openIdx + (isRaw ? 3 : 2);
      continue;
    }

    const end = closeIdx + (isRaw ? 3 : 2);
    spans.push({
      start: openIdx,
      end,
      raw: input.slice(openIdx, end),
      expr: input.slice(openIdx + (isRaw ? 3 : 2), closeIdx),
      isRaw,
    });
    i = end;
  }

  return spans;
}

function isPlainObject(val: unknown): boolean {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function interpolateTemplate(
  html: string,
  context: Record<string, unknown>,
  options?: InterpolateOptions
): string {
  if (!html.includes("{{")) return html;
  const spans = findMustacheSpans(html);
  if (spans.length === 0) return html;

  const chunks: string[] = [];
  let cursor = 0;

  for (const span of spans) {
    chunks.push(html.slice(cursor, span.start));
    cursor = span.end;

    const trimmed = span.expr.trim();
    if (!trimmed) {
      if (options?.ignoreSyntaxErrors) {
        chunks.push(span.raw);
        continue;
      }
      throw buildError({
        message: `[Buntic] Empty interpolation "{{ }}" in template.`,
        hint: `Provide a variable or expression inside "{{ ... }}", e.g. "{{ title }}" or "{{ active ? 'yes' : 'no' }}".`,
        snippet: span.raw,
        fallbackHtml: html,
        fallbackOffset: span.start,
        diag: options?.diag,
      });
    }

    let val: unknown;
    let filterRaw = false;
    let isSimpleLookup = false;

    // Preserve direct lookup compatibility for bare hyphenated keys (e.g. {{ card-title }})
    if (
      BARE_PATH_REGEX.test(trimmed) &&
      trimmed.includes("-") &&
      !trimmed.startsWith("-") &&
      !trimmed.startsWith(".") &&
      !trimmed.endsWith(".") &&
      !trimmed.includes("..")
    ) {
      isSimpleLookup = true;
      val = getNestedValue(context, trimmed);
    } else {
      isSimpleLookup =
        SIMPLE_EXPR_PATH_REGEX.test(trimmed) &&
        trimmed !== "true" &&
        trimmed !== "false" &&
        trimmed !== "null" &&
        trimmed !== "undefined";
      try {
        const res = evaluateExpressionWithMeta(trimmed, context);
        val = res.value;
        filterRaw = res.isRaw;
      } catch (err: unknown) {
        if (options?.ignoreSyntaxErrors) {
          chunks.push(span.raw);
          continue;
        }
        const hint = err instanceof ExpressionSyntaxError ? err.hint : undefined;
        throw buildError({
          message: `[Buntic] Invalid interpolation expression "${trimmed}".`,
          cause: err,
          hint:
            hint ||
            `Check expression syntax inside "{{ ... }}" (supported: paths, $['key'], obj["key"], !, arithmetic, comparisons, &&, ||, ??, ? :, | filters).`,
          snippet: span.raw,
          fallbackHtml: html,
          fallbackOffset: span.start,
          diag: options?.diag,
        });
      }
    }

    if (val === undefined || val === null) {
      chunks.push(isSimpleLookup ? span.raw : "");
      continue;
    }

    if (isPlainObject(val)) {
      const displayPath = options?.diag?.filePath
        ? formatTemplatePath(options.diag.filePath, options.diag.projectRoot)
        : "";
      const where = displayPath ? ` in "${displayPath}"` : "";
      logWarn(
        `Interpolation "{{ ${trimmed} }}"${where} resolved to a plain object and will render as "[object Object]". Access a specific property instead.`
      );
    }

    const strVal = String(val);
    const shouldEscape = options?.escapeHtml !== false && !span.isRaw && !filterRaw;
    chunks.push(shouldEscape ? escapeHtml(strVal) : strVal);
  }

  chunks.push(html.slice(cursor));
  return chunks.join("");
}

/**
 * Evaluates a component/layout attribute value, preserving non-string JS types
 * when the attribute is a single `{{ expr }}` span (e.g. `show="{{ false }}"`).
 */
export function evaluateAttributeValue(
  rawValue: string,
  context: Record<string, unknown>,
  options?: InterpolateOptions
): unknown {
  if (!rawValue.includes("{{")) {
    return rawValue;
  }
  const trimmedRaw = rawValue.trim();
  const spans = findMustacheSpans(trimmedRaw);
  if (
    spans.length === 1 &&
    spans[0].start === 0 &&
    spans[0].end === trimmedRaw.length &&
    !spans[0].isRaw
  ) {
    const expr = spans[0].expr.trim();
    if (!expr) return rawValue;
    if (
      BARE_PATH_REGEX.test(expr) &&
      expr.includes("-") &&
      !expr.startsWith("-") &&
      !expr.startsWith(".") &&
      !expr.endsWith(".") &&
      !expr.includes("..")
    ) {
      return getNestedValue(context, expr);
    }
    try {
      return evaluateExpression(expr, context);
    } catch (err: unknown) {
      const hint = err instanceof ExpressionSyntaxError ? err.hint : undefined;
      throw buildError({
        message: `[Buntic] Invalid attribute expression "${expr}".`,
        cause: err,
        hint,
        snippet: spans[0].raw,
        fallbackHtml: rawValue,
        fallbackOffset: 0,
        diag: options?.diag,
      });
    }
  }
  return interpolateTemplate(rawValue, context, { ...options, escapeHtml: false });
}

/**
 * Extracts top-level variable names referenced via `{{ var }}` or directive expressions
 * (`if`, `is`, `in`) in a template AST, used to avoid auto-forwarding explicitly consumed props.
 */
export function extractReferencedVars(nodes: TemplateNode[]): Set<string> {
  const vars = new Set<string>();

  const scanText = (text: string): void => {
    if (!text.includes("{{")) return;
    for (const span of findMustacheSpans(text)) {
      const trimmed = span.expr.trim();
      if (!trimmed) continue;
      if (BARE_PATH_REGEX.test(trimmed) && trimmed.includes("-")) {
        const rootKey = trimmed.split(".")[0];
        if (rootKey) vars.add(rootKey);
        continue;
      }
      for (const id of extractExpressionIdentifiers(trimmed)) {
        vars.add(id);
      }
    }
  };

  const scanExprIdentifiers = (expr: string): void => {
    const trimmed = expr.trim();
    if (BARE_PATH_REGEX.test(trimmed) && trimmed.includes("-")) {
      const rootKey = trimmed.split(".")[0];
      if (rootKey) vars.add(rootKey);
      return;
    }
    for (const id of extractExpressionIdentifiers(trimmed)) {
      vars.add(id);
    }
  };

  const visit = (list: TemplateNode[]): void => {
    for (const node of list) {
      if (node.type === "text") {
        scanText(node.value);
      } else if (node.type === "element") {
        for (const attr of node.attrs) {
          if (attr.hasValue) {
            scanText(attr.value);
            const lower = attr.name.toLowerCase();
            if (
              lower === "if" ||
              ((node.tagLower === "if" ||
                node.tagLower === "unless" ||
                node.tagLower === "match" ||
                node.tagLower === "class") &&
                lower === "is") ||
              (node.tagLower === "each" && lower === "in")
            ) {
              scanExprIdentifiers(attr.value);
            }
          }
        }
        if (node.rawContent !== undefined) {
          scanText(node.rawContent);
        }
        if (node.children.length > 0) {
          visit(node.children);
        }
      }
    }
  };

  visit(nodes);
  return vars;
}
