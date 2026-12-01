/**
 * Buntic Scoped CSS Processor (AST-backed)
 * Handles `<style scoped>` blocks, scoping registry, sibling CSS attachment,
 * `:host` compilation for Web Component `<template>` roots, and depth-ordered extraction.
 */

import { transformScopedCss } from "./css-scoper.ts";
import {
  analyzeSingleRoot,
  getAttr,
  hasAttr,
  mergeClasses,
  parseHtmlAst,
  serializeHtmlAst,
  serializeOpenTag,
  setAttr,
  type ElementNode,
  type TemplateNode,
} from "./html-ast.ts";

export { transformScopedCss };

export interface RootElementInfo {
  tag: string;
  openTagStart: number;
  openTagEnd: number;
  openTagRaw: string;
}

export interface ScopedCssExtraction {
  html: string;
  scopedRules: string[];
}

export interface ExtractScopedStylesOptions {
  /**
   * When true (inside a Web Component's Shadow DOM template), `<style scoped>` blocks
   * at root level (`parent === null`) compile `&` to `:host` instead of generating a `.bs-*` class.
   */
  rootIsShadowHost?: boolean;
}

/**
 * Validates whether an HTML string has exactly one top-level container element.
 * Returns information about the root element's opening tag, or null otherwise.
 */
export function findSingleRootElement(html: string): RootElementInfo | null {
  const ast = parseHtmlAst(html);
  const analysis = analyzeSingleRoot(ast);
  if (!analysis.root) return null;

  const root = analysis.root;
  return {
    tag: root.tag,
    openTagStart: root.start,
    openTagEnd: root.openTagEnd,
    openTagRaw: root.openTagRaw ?? serializeOpenTag(root),
  };
}

/**
 * Injects a scoped CSS block into the root element of an HTML template.
 * Returns null if the template does not have a single root element.
 */
export function attachSiblingScopedCss(
  html: string,
  cssContent: string
): string | null {
  const root = findSingleRootElement(html);
  if (!root) return null;

  const styleTag = `\n<style scoped>\n${cssContent}\n</style>`;
  return html.slice(0, root.openTagEnd) + styleTag + html.slice(root.openTagEnd);
}

export class ScopeRegistry {
  private registry = new Map<string, string>(); // classId -> normalizedCss

  /**
   * Generates a deterministic, collision-free scope class ID.
   */
  public getScopeId(cssContent: string): string {
    const normalized = cssContent.trim().replace(/\r\n/g, "\n");
    const hashNum = Bun.hash(normalized);
    const baseHash =
      "bs-" +
      (typeof hashNum === "bigint" ? hashNum.toString(36) : Number(hashNum).toString(36)).slice(0, 7);

    let candidate = baseHash;
    let counter = 1;

    while (this.registry.has(candidate)) {
      if (this.registry.get(candidate) === normalized) {
        return candidate;
      }
      candidate = `${baseHash}-${counter++}`;
    }

    this.registry.set(candidate, normalized);
    return candidate;
  }

  public clear(): void {
    this.registry.clear();
  }
}

/**
 * Extracts all `<style scoped>` blocks from HTML using the unified HTML Mini-AST,
 * injects deterministic scope classes onto enclosing parent elements, compiles
 * top-level Shadow DOM `<style scoped>` blocks to `:host` when `rootIsShadowHost` is set,
 * and orders emitted rules by ascending DOM depth.
 */
export function extractScopedStyles(
  html: string,
  registry: ScopeRegistry = new ScopeRegistry(),
  options: ExtractScopedStylesOptions = {}
): ScopedCssExtraction {
  const ast = parseHtmlAst(html);
  const ruleEntries = new Map<string, { css: string; depth: number; order: number }>();
  let orderCounter = 0;

  const processList = (
    nodes: TemplateNode[],
    parent: ElementNode | null,
    parentDepth: number
  ): TemplateNode[] => {
    const kept: TemplateNode[] = [];

    for (const node of nodes) {
      if (node.type !== "element") {
        kept.push(node);
        continue;
      }

      if (node.tagLower === "style" && hasAttr(node, "scoped")) {
        const cssContent = node.rawContent ?? "";

        if (parent) {
          const scopeClass = registry.getScopeId(cssContent);
          const merged = mergeClasses(getAttr(parent, "class"), scopeClass);
          setAttr(parent, "class", merged);

          const existing = ruleEntries.get(scopeClass);
          if (!existing) {
            const transformedCss = transformScopedCss(cssContent, scopeClass);
            if (transformedCss.trim()) {
              ruleEntries.set(scopeClass, {
                css: transformedCss,
                depth: parentDepth,
                order: orderCounter++,
              });
            }
          } else if (parentDepth > existing.depth) {
            existing.depth = parentDepth;
          }
        } else if (options.rootIsShadowHost) {
          const normalizedKey = `__shadow_host__:${cssContent.trim().replace(/\r\n/g, "\n")}`;
          if (!ruleEntries.has(normalizedKey)) {
            const transformedCss = transformScopedCss(cssContent, ":host", true);
            if (transformedCss.trim()) {
              ruleEntries.set(normalizedKey, {
                css: transformedCss,
                depth: 0,
                order: orderCounter++,
              });
            }
          }
        } else {
          const scopeClass = registry.getScopeId(cssContent);
          if (!ruleEntries.has(scopeClass)) {
            const transformedCss = transformScopedCss(cssContent, scopeClass);
            if (transformedCss.trim()) {
              ruleEntries.set(scopeClass, {
                css: transformedCss,
                depth: 0,
                order: orderCounter++,
              });
            }
          }
        }
        // Strip the <style scoped> element from output HTML
        continue;
      }

      if (node.children.length > 0) {
        node.children = processList(node.children, node, parentDepth + 1);
      }

      kept.push(node);
    }

    return kept;
  };

  const cleanedAst = processList(ast, null, 0);

  const scopedRules = Array.from(ruleEntries.values())
    .sort((a, b) => a.depth - b.depth || a.order - b.order)
    .map((entry) => entry.css);

  return {
    html: serializeHtmlAst(cleanedAst),
    scopedRules,
  };
}
