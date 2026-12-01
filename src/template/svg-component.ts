import { relative } from "node:path";
import type { ResolvedConfig } from "../types.ts";
import { logWarn } from "../utils/logger.ts";
import type { CssDependencyGraph } from "./css-graph.ts";
import { BunticTemplateError, formatTemplatePath, offsetToLineColumn } from "./errors.ts";
import {
  analyzeSingleRoot,
  mergeRootAttributes,
  parseHtmlAst,
  serializeHtmlAst,
  type ElementNode,
  type HtmlAttribute,
  type TemplateNode,
} from "./html-ast.ts";
import type { VirtualFileSystem } from "./vfs.ts";

/**
 * Validates that a component AST has exactly one root element, throwing a structured
 * `BunticTemplateError` otherwise.
 */
export function assertSingleRootNode(options: {
  nodes: TemplateNode[];
  templatePath: string;
  rawSource: string;
  projectRoot: string;
  kindLabel: "Component" | "SVG" | "Web Component";
}): ElementNode {
  const { nodes, templatePath, rawSource, projectRoot, kindLabel } = options;
  const analysis = analyzeSingleRoot(nodes);

  if (analysis.root) {
    return analysis.root;
  }

  const relPath = formatTemplatePath(templatePath, projectRoot);
  let detail: string;
  let hint: string;
  let errorOffset = 0;

  // Point the code frame at the offending node when possible
  const topElements = nodes.filter((n): n is ElementNode => n.type === "element");
  if (analysis.reason === "multiple" && topElements.length >= 2) {
    errorOffset = topElements[1].start;
    detail = `found ${topElements.length} root elements`;
    hint = `Wrap the ${kindLabel.toLowerCase()} template in a single root container element (e.g. <div>...</div> or <section>...</section>).`;
  } else if (analysis.reason === "text") {
    const textNode = nodes.find((n) => n.type === "text" && n.value.trim().length > 0);
    errorOffset = textNode ? textNode.start : 0;
    detail = `found loose root-level text outside a root element`;
    hint = `Wrap all content in "${relPath}" inside a single root HTML element.`;
  } else if (analysis.reason === "raw-top-level") {
    const rawNode = topElements.find((n) => n.tagLower === "script" || n.tagLower === "style");
    errorOffset = rawNode ? rawNode.start : 0;
    detail = `found a top-level <${rawNode?.tagLower ?? "style"}> outside the root element`;
    hint = `Move <${rawNode?.tagLower ?? "style"}> inside the single root element of "${relPath}".`;
  } else if (analysis.reason === "void") {
    errorOffset = topElements[0]?.start ?? 0;
    detail = `root element <${topElements[0]?.tag ?? ""}> is void or self-closing`;
    hint = `A ${kindLabel.toLowerCase()} must have a single non-void container element as its root.`;
  } else {
    detail = `template has no root element`;
    hint = `Add a single root HTML element to "${relPath}".`;
  }

  const { line, column } = offsetToLineColumn(rawSource, errorOffset);

  throw new BunticTemplateError({
    message: `[Buntic] ${kindLabel} "${relPath}" must have a single root element (${detail}).`,
    location: {
      filePath: templatePath,
      line,
      column,
      source: rawSource,
    },
    projectRoot,
    hint,
  });
}

/**
 * Inserts a co-located sibling `.css` file as a leading `<style scoped>` child
 * of `rootNode` in the AST.
 */
export async function attachSiblingCssToRootNode(options: {
  rootNode: ElementNode;
  siblingCssPath: string;
  vfs: VirtualFileSystem;
  cssGraph: CssDependencyGraph;
}): Promise<boolean> {
  const { rootNode, siblingCssPath, vfs, cssGraph } = options;

  if (!vfs.hasFile(siblingCssPath)) {
    return false;
  }

  let siblingCss = "";
  try {
    siblingCss = await cssGraph.flattenCss(siblingCssPath, vfs);
  } catch {
    siblingCss = await Bun.file(siblingCssPath).text();
  }

  if (siblingCss.trim().length === 0) {
    return false;
  }

  const styleNode: ElementNode = {
    type: "element",
    tag: "style",
    tagLower: "style",
    attrs: [{ name: "scoped", value: "", hasValue: false }],
    selfClosing: false,
    isVoid: false,
    rawContent: `\n${siblingCss}\n`,
    children: [],
    start: -1,
    openTagEnd: -1,
    end: -1,
  };

  rootNode.children.unshift(
    { type: "text", value: "\n", start: -1, end: -1 },
    styleNode
  );
  return true;
}

/**
 * Attaches a co-located sibling `.css` file as `<style scoped>` to an HTML/SVG template
 * string that has a single root element, emitting a warning for Pages with multiple roots.
 */
export async function attachSiblingCssIfPresent(options: {
  templateHtml: string;
  templatePath: string;
  siblingCssPath: string;
  kindLabel: "Page" | "Component" | "SVG";
  config: ResolvedConfig;
  vfs: VirtualFileSystem;
  cssGraph: CssDependencyGraph;
}): Promise<string> {
  const { templateHtml, templatePath, siblingCssPath, kindLabel, config, vfs, cssGraph } = options;

  if (!vfs.hasFile(siblingCssPath)) {
    return templateHtml;
  }

  const nodes = parseHtmlAst(templateHtml);
  const analysis = analyzeSingleRoot(nodes);
  if (!analysis.root) {
    const relTarget = relative(config.root, templatePath);
    const relCss = relative(config.root, siblingCssPath);
    logWarn(
      `${kindLabel} "${relTarget}" has a sibling CSS file ("${relCss}"), but does not have a single root element. Scoped styles were not applied.`
    );
    return templateHtml;
  }

  const attached = await attachSiblingCssToRootNode({
    rootNode: analysis.root,
    siblingCssPath,
    vfs,
    cssGraph,
  });

  return attached ? serializeHtmlAst(nodes) : templateHtml;
}

/**
 * Merges passthrough HTML attributes onto the root `<svg>` element of an inline SVG string.
 */
export function mergeSvgAttributes(svgHtml: string, props: Record<string, string>): string {
  const nodes = parseHtmlAst(svgHtml);
  const analysis = analyzeSingleRoot(nodes);
  if (!analysis.root) return svgHtml;

  const incoming: HtmlAttribute[] = Object.entries(props).map(([name, value]) => ({
    name,
    value,
    hasValue: true,
    quote: '"',
  }));
  mergeRootAttributes(analysis.root, incoming, "svg");
  return serializeHtmlAst(nodes);
}

/**
 * Loads an inline SVG component as an AST node, strips XML/DOCTYPE prologues, validates
 * single `<svg>` root, attaches sibling `.css` if present, and merges passthrough attributes.
 */
export async function renderSvgComponentNode(options: {
  compPath: string;
  incomingAttrs: HtmlAttribute[];
  config: ResolvedConfig;
  vfs: VirtualFileSystem;
  cssGraph: CssDependencyGraph;
}): Promise<ElementNode> {
  const { compPath, incomingAttrs, config, vfs, cssGraph } = options;

  const rawSvg = await vfs.readText(compPath);
  const parsed = parseHtmlAst(rawSvg);
  // Strip XML prologues and DOCTYPE declarations for clean HTML5 inline SVG
  const cleaned = parsed.filter((n) => n.type !== "doctype");

  const root = assertSingleRootNode({
    nodes: cleaned,
    templatePath: compPath,
    rawSource: rawSvg,
    projectRoot: config.root,
    kindLabel: "SVG",
  });

  const siblingCssPath = compPath.replace(/\.svg$/i, ".css");
  await attachSiblingCssToRootNode({
    rootNode: root,
    siblingCssPath,
    vfs,
    cssGraph,
  });

  mergeRootAttributes(root, incomingAttrs, "svg");
  return root;
}

/**
 * Loads an inline SVG component and returns the rendered HTML string.
 */
export async function renderSvgComponent(options: {
  compPath: string;
  props: Record<string, string>;
  config: ResolvedConfig;
  vfs: VirtualFileSystem;
  cssGraph: CssDependencyGraph;
}): Promise<string> {
  const incomingAttrs: HtmlAttribute[] = Object.entries(options.props).map(([name, value]) => ({
    name,
    value,
    hasValue: true,
    quote: '"',
  }));
  const root = await renderSvgComponentNode({
    compPath: options.compPath,
    incomingAttrs,
    config: options.config,
    vfs: options.vfs,
    cssGraph: options.cssGraph,
  });
  return serializeHtmlAst([root]);
}
