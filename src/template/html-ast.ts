/**
 * Unified, zero-dependency HTML Mini-AST parser, serializer, and structural helpers.
 *
 * Replaces ad-hoc HTML regexes across Buntic (<layout>, <component>, <each>, <if>, <unless>,
 * <match>, conditional if="...", named slot="...", <style scoped>, DSD Web Components,
 * <photo>, and <seo>) with a single balanced, quote-aware AST.
 */

export const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export const RAW_TEXT_ELEMENTS = new Set(["script", "style"]);

export interface HtmlAttribute {
  name: string;
  value: string;
  hasValue: boolean;
  quote?: '"' | "'";
}

export interface TextNode {
  type: "text";
  value: string;
  start: number;
  end: number;
}

export interface CommentNode {
  type: "comment";
  raw: string;
  start: number;
  end: number;
}

export interface DoctypeNode {
  type: "doctype";
  raw: string;
  start: number;
  end: number;
}

export interface ElementNode {
  type: "element";
  tag: string;
  tagLower: string;
  attrs: HtmlAttribute[];
  selfClosing: boolean;
  isVoid: boolean;
  unclosed?: boolean;
  rawContent?: string;
  children: TemplateNode[];
  start: number;
  openTagEnd: number;
  end: number;
  openTagRaw?: string;
}

export type TemplateNode = TextNode | CommentNode | DoctypeNode | ElementNode;

export type AttributeMergeMode = "html" | "svg" | "web-component";

export interface SingleRootAnalysis {
  root: ElementNode | null;
  reason?: "empty" | "multiple" | "text" | "void" | "raw-top-level";
  elementCount: number;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 45 || // -
    code === 95 || // _
    code === 58 // :
  );
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

/**
 * Parses attributes inside an opening tag starting right after the tag name.
 * Returns parsed attributes, whether the tag is self-closing, and the index of `>` (or -1).
 */
function parseOpenTagAttributes(
  html: string,
  startIdx: number
): { attrs: HtmlAttribute[]; selfClosing: boolean; closeIdx: number } {
  const len = html.length;
  const attrs: HtmlAttribute[] = [];
  let i = startIdx;
  let selfClosing = false;

  while (i < len) {
    while (i < len && isWhitespace(html[i])) i++;
    if (i >= len) return { attrs, selfClosing: false, closeIdx: -1 };

    if (html[i] === ">") {
      return { attrs, selfClosing, closeIdx: i };
    }

    if (html[i] === "/") {
      let k = i + 1;
      while (k < len && isWhitespace(html[k])) k++;
      if (k < len && html[k] === ">") {
        return { attrs, selfClosing: true, closeIdx: k };
      }
      // Stray slash inside tag attributes: skip it
      i++;
      continue;
    }

    // Parse attribute name
    const nameStart = i;
    while (
      i < len &&
      !isWhitespace(html[i]) &&
      html[i] !== "=" &&
      html[i] !== ">" &&
      html[i] !== "/" &&
      html[i] !== '"' &&
      html[i] !== "'"
    ) {
      i++;
    }

    if (i === nameStart) {
      // Unexpected character (e.g. stray quote), advance safely to avoid infinite loop
      i++;
      continue;
    }

    const name = html.slice(nameStart, i);

    // Check for `=`
    let j = i;
    while (j < len && isWhitespace(html[j])) j++;

    if (j < len && html[j] === "=") {
      j++;
      while (j < len && isWhitespace(html[j])) j++;

      if (j < len && (html[j] === '"' || html[j] === "'")) {
        const quote = html[j] as '"' | "'";
        j++;
        const valStart = j;
        const valEnd = html.indexOf(quote, j);
        if (valEnd === -1) {
          return { attrs, selfClosing: false, closeIdx: -1 };
        }
        attrs.push({
          name,
          value: html.slice(valStart, valEnd),
          hasValue: true,
          quote,
        });
        i = valEnd + 1;
      } else {
        // Unquoted value: stops at whitespace, `>`, or `/` directly before `>`
        const valStart = j;
        while (j < len && !isWhitespace(html[j]) && html[j] !== ">") {
          if (html[j] === "/" && j + 1 < len && html[j + 1] === ">") {
            break;
          }
          j++;
        }
        attrs.push({
          name,
          value: html.slice(valStart, j),
          hasValue: true,
        });
        i = j;
      }
    } else {
      attrs.push({
        name,
        value: "",
        hasValue: false,
      });
      i = j;
    }
  }

  return { attrs, selfClosing: false, closeIdx: -1 };
}

/**
 * Parses an HTML / template string into a balanced AST of `TemplateNode[]`.
 */
export function parseHtmlAst(html: string): TemplateNode[] {
  const rootChildren: TemplateNode[] = [];
  const stack: ElementNode[] = [];
  const len = html.length;
  let i = 0;

  const appendNode = (node: TemplateNode): void => {
    const parent = stack.length > 0 ? stack[stack.length - 1] : null;
    const target = parent ? parent.children : rootChildren;
    if (node.type === "text" && target.length > 0) {
      const prev = target[target.length - 1];
      if (prev.type === "text") {
        prev.value += node.value;
        prev.end = node.end;
        return;
      }
    }
    target.push(node);
  };

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      if (i < len) {
        appendNode({ type: "text", value: html.slice(i), start: i, end: len });
      }
      break;
    }

    if (lt > i) {
      appendNode({ type: "text", value: html.slice(i, lt), start: i, end: lt });
    }
    i = lt;

    // 1. HTML comment: <!-- ... -->
    if (html.startsWith("<!--", i)) {
      const commentEnd = html.indexOf("-->", i + 4);
      const end = commentEnd === -1 ? len : commentEnd + 3;
      appendNode({ type: "comment", raw: html.slice(i, end), start: i, end });
      i = end;
      continue;
    }

    // 2. XML prologue / processing instruction: <? ... ?>
    if (html[i + 1] === "?") {
      const endIdx = html.indexOf("?>", i + 2);
      const end = endIdx === -1 ? len : endIdx + 2;
      appendNode({ type: "doctype", raw: html.slice(i, end), start: i, end });
      i = end;
      continue;
    }

    // 3. Doctype / declaration: <!doctype ...> or <![CDATA[...]]>
    if (html[i + 1] === "!") {
      if (html.startsWith("<![CDATA[", i)) {
        const cdataEnd = html.indexOf("]]>", i + 9);
        const end = cdataEnd === -1 ? len : cdataEnd + 3;
        appendNode({ type: "doctype", raw: html.slice(i, end), start: i, end });
        i = end;
        continue;
      }
      let quote: string | null = null;
      let k = i + 2;
      while (k < len) {
        const ch = html[k];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          break;
        }
        k++;
      }
      const end = k < len ? k + 1 : len;
      appendNode({ type: "doctype", raw: html.slice(i, end), start: i, end });
      i = end;
      continue;
    }

    // 4. Closing tag: </tagName>
    if (html[i + 1] === "/" && i + 2 < len && isAsciiLetter(html.charCodeAt(i + 2))) {
      let j = i + 2;
      const nameStart = j;
      while (j < len && isTagNameChar(html.charCodeAt(j))) j++;
      const closeTagLower = html.slice(nameStart, j).toLowerCase();
      while (j < len && isWhitespace(html[j])) j++;

      if (j < len && html[j] === ">") {
        const closeEnd = j + 1;
        // Find matching opening tag on stack
        let matchIdx = -1;
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].tagLower === closeTagLower) {
            matchIdx = s;
            break;
          }
        }

        if (matchIdx !== -1) {
          // Mark any intervening unclosed elements so serialization stays lossless
          for (let s = stack.length - 1; s > matchIdx; s--) {
            stack[s].unclosed = true;
            stack[s].end = i;
          }
          const matched = stack[matchIdx];
          matched.end = closeEnd;
          stack.splice(matchIdx);
        } else {
          // Unmatched closing tag: preserve literally as text
          appendNode({
            type: "text",
            value: html.slice(i, closeEnd),
            start: i,
            end: closeEnd,
          });
        }

        i = closeEnd;
        continue;
      }
    }

    // 5. Opening tag: <tagName ...>
    if (i + 1 < len && isAsciiLetter(html.charCodeAt(i + 1))) {
      let j = i + 1;
      const nameStart = j;
      while (j < len && isTagNameChar(html.charCodeAt(j))) j++;
      const tag = html.slice(nameStart, j);
      const tagLower = tag.toLowerCase();

      // Tag name must end with whitespace, `>`, or `/`
      if (j < len && (isWhitespace(html[j]) || html[j] === ">" || html[j] === "/")) {
        const { attrs, selfClosing, closeIdx } = parseOpenTagAttributes(html, j);
        if (closeIdx !== -1) {
          const openTagEnd = closeIdx + 1;
          const isVoid = VOID_ELEMENTS.has(tagLower);
          const openTagRaw = html.slice(i, openTagEnd);

          // Raw text elements (<script> and <style>)
          if (RAW_TEXT_ELEMENTS.has(tagLower) && !selfClosing) {
            const closeRegex = new RegExp(`<\\/${tagLower}\\s*>`, "i");
            const rest = html.slice(openTagEnd);
            const closeMatch = closeRegex.exec(rest);
            const rawContent = closeMatch ? rest.slice(0, closeMatch.index) : rest;
            const end = closeMatch
              ? openTagEnd + closeMatch.index + closeMatch[0].length
              : len;

            appendNode({
              type: "element",
              tag,
              tagLower,
              attrs,
              selfClosing: false,
              isVoid: false,
              unclosed: !closeMatch,
              rawContent,
              children: [],
              start: i,
              openTagEnd,
              end,
              openTagRaw,
            });
            i = end;
            continue;
          }

          const el: ElementNode = {
            type: "element",
            tag,
            tagLower,
            attrs,
            selfClosing,
            isVoid,
            children: [],
            start: i,
            openTagEnd,
            end: openTagEnd,
            openTagRaw,
          };

          appendNode(el);

          if (!selfClosing && !isVoid) {
            stack.push(el);
          }

          i = openTagEnd;
          continue;
        }
      }
    }

    // Stray `<`: emit as text and advance by 1
    appendNode({ type: "text", value: "<", start: i, end: i + 1 });
    i++;
  }

  // Mark any tags left open at EOF as unclosed
  for (const openEl of stack) {
    openEl.unclosed = true;
    openEl.end = len;
  }

  return rootChildren;
}

/**
 * Serializes an attribute list back to an HTML attribute string (with leading space if non-empty).
 */
export function serializeAttrs(attrs: HtmlAttribute[]): string {
  if (attrs.length === 0) return "";
  const parts: string[] = [];
  for (const attr of attrs) {
    if (!attr.hasValue) {
      parts.push(attr.name);
      continue;
    }
    let quote: '"' | "'" = attr.quote ?? '"';
    let value = attr.value;
    if (quote === '"' && value.includes('"')) {
      if (!value.includes("'")) {
        quote = "'";
      } else {
        value = value.replace(/"/g, "&quot;");
      }
    } else if (quote === "'" && value.includes("'")) {
      if (!value.includes('"')) {
        quote = '"';
      } else {
        value = value.replace(/'/g, "&#39;");
      }
    }
    parts.push(`${attr.name}=${quote}${value}${quote}`);
  }
  return " " + parts.join(" ");
}

/**
 * Serializes a single opening tag (e.g. `<div class="card">` or `<photo src="a.png" />`).
 */
export function serializeOpenTag(node: ElementNode): string {
  const attrsStr = serializeAttrs(node.attrs);
  if (node.selfClosing) {
    return `<${node.tag}${attrsStr} />`;
  }
  return `<${node.tag}${attrsStr}>`;
}

/**
 * Serializes a single `TemplateNode` back into HTML.
 */
export function serializeHtmlNode(node: TemplateNode): string {
  if (node.type === "text") return node.value;
  if (node.type === "comment" || node.type === "doctype") return node.raw;

  const openTag = serializeOpenTag(node);
  if (node.selfClosing || node.isVoid) {
    return openTag;
  }

  if (node.rawContent !== undefined) {
    return node.unclosed
      ? `${openTag}${node.rawContent}`
      : `${openTag}${node.rawContent}</${node.tag}>`;
  }

  const inner = serializeHtmlAst(node.children);
  return node.unclosed ? `${openTag}${inner}` : `${openTag}${inner}</${node.tag}>`;
}

/**
 * Serializes an array of `TemplateNode`s back into an HTML string.
 */
export function serializeHtmlAst(nodes: TemplateNode[]): string {
  let out = "";
  for (const node of nodes) {
    out += serializeHtmlNode(node);
  }
  return out;
}

/**
 * Deep-clones a `TemplateNode` (used when reusing template ASTs across `<each>` iterations).
 */
export function cloneNode<T extends TemplateNode>(node: T): T {
  if (node.type !== "element") {
    return { ...node };
  }
  return {
    ...node,
    attrs: node.attrs.map((a) => ({ ...a })),
    children: node.children.map((c) => cloneNode(c)),
  } as T;
}

export function cloneNodes(nodes: TemplateNode[]): TemplateNode[] {
  return nodes.map((n) => cloneNode(n));
}

// ---------------------------------------------------------------------------
// Attribute Helpers
// ---------------------------------------------------------------------------

export function findAttr(node: ElementNode, name: string): HtmlAttribute | undefined {
  const lower = name.toLowerCase();
  return node.attrs.find((a) => a.name.toLowerCase() === lower);
}

export function hasAttr(node: ElementNode, name: string): boolean {
  return findAttr(node, name) !== undefined;
}

export function getAttr(node: ElementNode, name: string): string | undefined {
  const attr = findAttr(node, name);
  return attr ? attr.value : undefined;
}

export function setAttr(
  node: ElementNode,
  name: string,
  value: string,
  hasValue = true
): void {
  const lower = name.toLowerCase();
  const existing = node.attrs.find((a) => a.name.toLowerCase() === lower);
  if (existing) {
    existing.value = value;
    existing.hasValue = hasValue;
  } else {
    node.attrs.push({ name, value, hasValue, quote: '"' });
  }
}

export function removeAttr(node: ElementNode, name: string): boolean {
  const lower = name.toLowerCase();
  const idx = node.attrs.findIndex((a) => a.name.toLowerCase() === lower);
  if (idx === -1) return false;
  node.attrs.splice(idx, 1);
  return true;
}

/**
 * Converts an element's attributes to a key/value record (compatible with `parseHtmlAttributes`).
 */
export function attrsToRecord(
  node: ElementNode,
  booleanDefault = "true"
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const attr of node.attrs) {
    record[attr.name] = attr.hasValue ? attr.value : booleanDefault;
  }
  return record;
}

// ---------------------------------------------------------------------------
// Unified Class, Style & Root Attribute Merging
// ---------------------------------------------------------------------------

export function mergeClasses(base: string | undefined, extra: string | undefined): string {
  const tokens: string[] = [];
  if (base) {
    for (const part of base.trim().split(/\s+/)) {
      if (part) tokens.push(part);
    }
  }
  if (extra) {
    for (const part of extra.trim().split(/\s+/)) {
      if (part) tokens.push(part);
    }
  }
  return Array.from(new Set(tokens)).join(" ");
}

export function mergeStyles(base: string | undefined, extra: string | undefined): string {
  const a = (base ?? "").trim().replace(/;+\s*$/, "");
  const b = (extra ?? "").trim().replace(/;+\s*$/, "");
  if (!a) return b;
  if (!b) return a;
  return `${a}; ${b}`;
}

export function isHtmlForwardedAttr(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === "class" ||
    lower === "style" ||
    lower === "id" ||
    lower === "role" ||
    lower.startsWith("data-") ||
    lower.startsWith("aria-")
  );
}

const SHADOWROOT_TEMPLATE_ATTRS = new Set([
  "shadowrootmode",
  "shadowrootdelegatesfocus",
  "shadowrootclonable",
  "shadowrootserializable",
]);

/**
 * Unified root attribute merging across all 3 component types:
 * - `"html"`: merges `class`/`style` and forwards `id`, `role`, `data-*`, `aria-*`
 *   (unless explicitly referenced as a template variable in `usedTemplateVars`).
 *   Never forwards `src`, `if`, `slot`, or data props like `title`, `msg`, etc.
 * - `"svg"`: merges `class`/`style` and forwards all other attributes except `src` and `if`.
 * - `"web-component"`: merges `<template>` root defaults (`incoming`) onto the Custom Element
 *   host (`targetRoot`): base classes/styles come first, caller attributes take precedence for
 *   scalar attributes, and `shadowroot*` attributes are excluded from the host.
 */
export function mergeRootAttributes(
  targetRoot: ElementNode,
  incoming: HtmlAttribute[],
  mode: AttributeMergeMode,
  usedTemplateVars?: ReadonlySet<string>
): void {
  if (mode === "web-component") {
    // `targetRoot` is the Custom Element host (caller); `incoming` are the `<template>` root attrs (base defaults)
    for (const attr of incoming) {
      const lower = attr.name.toLowerCase();
      if (SHADOWROOT_TEMPLATE_ATTRS.has(lower)) continue;

      if (lower === "class") {
        const hostClass = getAttr(targetRoot, "class");
        const combined = mergeClasses(attr.value, hostClass);
        if (combined) setAttr(targetRoot, "class", combined);
      } else if (lower === "style") {
        const hostStyle = getAttr(targetRoot, "style");
        const combined = mergeStyles(attr.value, hostStyle);
        if (combined) setAttr(targetRoot, "style", combined);
      } else if (!hasAttr(targetRoot, attr.name)) {
        // Base attribute applies as default unless caller already specified it on the host
        targetRoot.attrs.push({ ...attr });
      }
    }
    return;
  }

  for (const attr of incoming) {
    const lower = attr.name.toLowerCase();
    if (lower === "src" || lower === "if") continue;

    if (mode === "html") {
      if (lower === "slot") continue;
      if (!isHtmlForwardedAttr(attr.name)) continue;
      if (usedTemplateVars && (usedTemplateVars.has(attr.name) || usedTemplateVars.has(lower))) {
        continue;
      }
    }

    if (lower === "class") {
      const baseClass = getAttr(targetRoot, "class");
      const combined = mergeClasses(baseClass, attr.value);
      if (combined) setAttr(targetRoot, "class", combined);
    } else if (lower === "style") {
      const baseStyle = getAttr(targetRoot, "style");
      const combined = mergeStyles(baseStyle, attr.value);
      if (combined) setAttr(targetRoot, "style", combined);
    } else {
      const value = attr.hasValue ? attr.value : "true";
      setAttr(targetRoot, attr.name, value, attr.hasValue || mode === "svg");
    }
  }
}

// ---------------------------------------------------------------------------
// Structural Analysis & Traversal
// ---------------------------------------------------------------------------

/**
 * Checks whether a list of top-level AST nodes represents a single non-void,
 * non-raw-text container element (allowing surrounding whitespace, comments, and doctypes).
 */
export function analyzeSingleRoot(nodes: TemplateNode[]): SingleRootAnalysis {
  let root: ElementNode | null = null;
  let elementCount = 0;

  for (const node of nodes) {
    if (node.type === "comment" || node.type === "doctype") {
      continue;
    }
    if (node.type === "text") {
      if (node.value.trim().length > 0) {
        return { root: null, reason: "text", elementCount };
      }
      continue;
    }

    // ElementNode
    if (RAW_TEXT_ELEMENTS.has(node.tagLower)) {
      return { root: null, reason: "raw-top-level", elementCount };
    }
    if (node.isVoid || node.selfClosing) {
      return { root: null, reason: "void", elementCount };
    }

    elementCount++;
    if (elementCount > 1) {
      return { root: null, reason: "multiple", elementCount };
    }
    root = node;
  }

  if (!root) {
    return { root: null, reason: "empty", elementCount: 0 };
  }

  return { root, elementCount: 1 };
}

/**
 * Walks every `ElementNode` in the AST in pre-order, passing parent and 1-based depth.
 */
export function walkElements(
  nodes: TemplateNode[],
  visitor: (el: ElementNode, parent: ElementNode | null, depth: number) => void,
  parent: ElementNode | null = null,
  depth = 1
): void {
  for (const node of nodes) {
    if (node.type === "element") {
      visitor(node, parent, depth);
      if (node.children.length > 0) {
        walkElements(node.children, visitor, node, depth + 1);
      }
    }
  }
}

/**
 * Builds a concise snippet for diagnostics from an ElementNode and its original source string.
 */
export function getNodeSourceSlice(source: string, node: ElementNode): {
  snippet: string;
  openTag: string;
} {
  const openTag =
    node.openTagRaw ??
    (node.start >= 0 && node.openTagEnd <= source.length
      ? source.slice(node.start, node.openTagEnd)
      : serializeOpenTag(node));
  const snippet =
    node.start >= 0 && node.end <= source.length && node.end > node.start
      ? source.slice(node.start, node.end)
      : serializeHtmlNode(node);
  return { snippet, openTag };
}
