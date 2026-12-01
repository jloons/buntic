import { relative } from "node:path";
import type { ResolvedConfig } from "../types.ts";
import { injectIntoHead } from "../utils/html.ts";
import { logWarn } from "../utils/logger.ts";
import type { CssDependencyGraph } from "./css-graph.ts";
import {
  getAttr,
  hasAttr,
  mergeRootAttributes,
  parseHtmlAst,
  serializeHtmlAst,
  walkElements,
  type ElementNode,
  type HtmlAttribute,
  type TemplateNode,
} from "./html-ast.ts";
import { extractScopedStyles, type ScopeRegistry } from "./scoped-css.ts";
import { assertSingleRootNode } from "./svg-component.ts";
import type { VirtualFileSystem } from "./vfs.ts";
import { findTriadForScript, RESERVED_W3C_TAGS } from "./web-components.ts";

const SHADOWROOT_TEMPLATE_ATTRS = new Set([
  "shadowrootmode",
  "shadowrootdelegatesfocus",
  "shadowrootclonable",
  "shadowrootserializable",
]);

/**
 * Checks whether an HTML string already contains a `<script>` tag pointing to `srcPath`,
 * ignoring commented-out `<script>` tags via the unified AST.
 */
export function hasScriptWithSrc(html: string, srcPath: string): boolean {
  const cleanSrc = srcPath.replace(/^\/+/, "");
  const ast = parseHtmlAst(html);
  let found = false;

  walkElements(ast, (el) => {
    if (found || el.tagLower !== "script") return;
    const src = getAttr(el, "src");
    if (!src) return;
    const existingSrc = src.replace(/^\/+/, "");
    if (existingSrc === cleanSrc || existingSrc.endsWith("/" + cleanSrc)) {
      found = true;
    }
  });

  return found;
}

function hasExpandedDsdTemplate(el: ElementNode): boolean {
  for (const child of el.children) {
    if (child.type === "text" && child.value.trim() === "") continue;
    if (child.type === "comment") continue;
    return (
      child.type === "element" &&
      child.tagLower === "template" &&
      hasAttr(child, "shadowrootmode")
    );
  }
  return false;
}

/**
 * Scans HTML via the unified AST for Custom Element tags (e.g. `<counter-button>`),
 * expands Declarative Shadow DOM (`<template shadowrootmode="open">`) recursively when
 * triad `.html`/`.css` files exist, merges optional root `<template>` attributes onto the
 * host element, and auto-injects `<script type="module" src="...">` into `<head>`.
 */
export async function resolveWebComponentsInHtml(options: {
  html: string;
  context: Record<string, unknown>;
  config: ResolvedConfig;
  vfs: VirtualFileSystem;
  cssGraph: CssDependencyGraph;
  scopeRegistry: ScopeRegistry;
  warnedUnknownTags: Set<string>;
  resolveTemplateFn: (
    html: string,
    context: Record<string, unknown>,
    currentFile: string
  ) => Promise<string>;
}): Promise<string> {
  const {
    html,
    context,
    config,
    vfs,
    cssGraph,
    scopeRegistry,
    warnedUnknownTags,
    resolveTemplateFn,
  } = options;

  const scriptsToInject: string[] = [];
  const injectedPaths = new Set<string>();

  const globalRoot = cssGraph.getGlobalRoot();
  let globalCssBlock = "";
  if (globalRoot.root) {
    if (config.cssStrategy === "inline") {
      const globalCss = await cssGraph.flattenCss(globalRoot.root, vfs);
      globalCssBlock = `<style data-buntic="global">\n${globalCss.trim()}\n</style>`;
    } else if (globalRoot.relativeRoot) {
      const globalPublicHref = `/${globalRoot.relativeRoot.replace(/\\/g, "/")}`;
      globalCssBlock = `<link rel="stylesheet" href="${globalPublicHref}">`;
    }
  }

  const ast = parseHtmlAst(html);
  const existingScriptsHtml = html;

  let iterations = 0;
  const maxIterations = 10;

  while (iterations < maxIterations) {
    iterations++;

    const customElements: ElementNode[] = [];
    walkElements(ast, (el) => {
      if (el.tagLower.includes("-")) {
        customElements.push(el);
      }
    });

    let modified = false;

    for (const el of customElements) {
      const tag = el.tagLower;
      const scriptPath = vfs.registry.findScriptForTag(tag);

      if (!scriptPath) {
        if (!RESERVED_W3C_TAGS.has(tag) && !warnedUnknownTags.has(tag)) {
          warnedUnknownTags.add(tag);
          logWarn(
            `Custom Element "<${tag}>" was found in HTML, but no matching Web Component file was found in the project.`
          );
        }
        continue;
      }

      vfs.registry.markTagUsed(tag);
      const rel = relative(config.root, scriptPath).replace(/\\/g, "/");
      const publicSrc = rel.startsWith("/") ? rel : `/${rel}`;

      if (!injectedPaths.has(publicSrc) && !hasScriptWithSrc(existingScriptsHtml, publicSrc)) {
        injectedPaths.add(publicSrc);
        scriptsToInject.push(`<script type="module" src="${publicSrc}"></script>`);
      }

      const triad = findTriadForScript(scriptPath, (p) => vfs.hasFile(p));
      if (!triad || (!triad.htmlPath && !triad.cssPath)) continue;

      if (hasExpandedDsdTemplate(el)) continue;

      let siblingCssBlock = "";
      if (triad.cssPath) {
        let siblingCss = "";
        try {
          siblingCss = await cssGraph.flattenCss(triad.cssPath, vfs);
        } catch {
          siblingCss = await Bun.file(triad.cssPath).text();
        }

        siblingCss = siblingCss.replace(/(^|[^a-zA-Z0-9_-])&(?![\w-])/g, "$1:host");
        if (siblingCss.trim().length > 0) {
          siblingCssBlock = `<style>\n${siblingCss.trim()}\n</style>`;
        }
      }

      let templateHtml = "<slot></slot>";
      let scopedDsdCssBlock = "";
      let dsdTemplateAttrs: HtmlAttribute[] = [
        { name: "shadowrootmode", value: "open", hasValue: true, quote: '"' },
      ];

      if (triad.htmlPath) {
        let rawHtml = "";
        try {
          rawHtml = await vfs.readText(triad.htmlPath);
        } catch {
          rawHtml = await Bun.file(triad.htmlPath).text();
        }

        const rawAst = parseHtmlAst(rawHtml);
        const hasTopLevelTemplate = rawAst.some(
          (n): n is ElementNode => n.type === "element" && n.tagLower === "template"
        );

        let innerRawHtml = rawHtml;

        if (hasTopLevelTemplate) {
          // Explicit <template> root must be the ONLY root element
          const templateRoot = assertSingleRootNode({
            nodes: rawAst,
            templatePath: triad.htmlPath,
            rawSource: rawHtml,
            projectRoot: config.root,
            kindLabel: "Web Component",
          });

          // Merge non-shadowroot attributes (class, style, id, role, data-*, aria-*, etc.) onto host
          mergeRootAttributes(el, templateRoot.attrs, "web-component");

          // Preserve explicit shadowroot* attributes (defaulting shadowrootmode="open")
          const explicitShadowAttrs = templateRoot.attrs
            .filter((a) => SHADOWROOT_TEMPLATE_ATTRS.has(a.name.toLowerCase()))
            .map((a) => ({ ...a }));
          if (!explicitShadowAttrs.some((a) => a.name.toLowerCase() === "shadowrootmode")) {
            explicitShadowAttrs.unshift({
              name: "shadowrootmode",
              value: "open",
              hasValue: true,
              quote: '"',
            });
          }
          dsdTemplateAttrs = explicitShadowAttrs;

          innerRawHtml = serializeHtmlAst(templateRoot.children);
        }

        let evaluatedHtml = await resolveTemplateFn(innerRawHtml, context, triad.htmlPath);

        if (evaluatedHtml.includes("<style") && evaluatedHtml.includes("scoped")) {
          const extracted = extractScopedStyles(evaluatedHtml, scopeRegistry, {
            rootIsShadowHost: true,
          });
          evaluatedHtml = extracted.html;
          if (extracted.scopedRules.length > 0) {
            scopedDsdCssBlock = `<style data-buntic="dsd-scoped">\n${extracted.scopedRules.join("\n\n")}\n</style>`;
          }
        }

        templateHtml = evaluatedHtml.trim();
      }

      const shadowParts: string[] = [];
      if (globalCssBlock) shadowParts.push(globalCssBlock);
      if (siblingCssBlock) shadowParts.push(siblingCssBlock);
      if (scopedDsdCssBlock) shadowParts.push(scopedDsdCssBlock);
      if (templateHtml) shadowParts.push(templateHtml);

      const dsdContent = `\n${shadowParts.join("\n")}\n`;
      const dsdChildren: TemplateNode[] = parseHtmlAst(dsdContent);

      const dsdTemplateNode: ElementNode = {
        type: "element",
        tag: "template",
        tagLower: "template",
        attrs: dsdTemplateAttrs,
        selfClosing: false,
        isVoid: false,
        children: dsdChildren,
        start: -1,
        openTagEnd: -1,
        end: -1,
      };

      el.selfClosing = false;
      el.children.unshift(
        { type: "text", value: "\n", start: -1, end: -1 },
        dsdTemplateNode
      );
      modified = true;
    }

    if (!modified) {
      break;
    }
  }

  let result = serializeHtmlAst(ast);

  if (scriptsToInject.length > 0) {
    result = injectIntoHead(result, `  ${scriptsToInject.join("\n  ")}`, "append");
  }

  return result;
}
