import { existsSync } from "node:fs";
import { extname, relative } from "node:path";
import type { ResolvedConfig } from "../types.ts";
import { logWarn } from "../utils/logger.ts";
import { CssDependencyGraph } from "./css-graph.ts";
import { resolvePageCss } from "./css-resolver.ts";
import { loadGlobalData, type TemplateContext } from "./data-loader.ts";
import {
  assertNoStrayClassMarkers,
  createClassMarkerNode,
  evaluateAttributeValue,
  evaluateClassDecisionNodes,
  evaluateConditionalAttr,
  evaluateDecisionElement,
  extractClassMarkers,
  extractClassTokensFromNodes,
  extractReferencedVars,
  getNestedValue,
  interpolateTemplate,
  resolveConditionals,
  trimBranchNodes,
} from "./directives.ts";
import { hasScriptWithSrc, resolveWebComponentsInHtml } from "./dsd-renderer.ts";
import { BunticTemplateError, findSnippetLocation, formatTemplatePath } from "./errors.ts";
import {
  attrsToRecord,
  cloneNodes,
  getAttr,
  getNodeSourceSlice,
  hasAttr,
  mergeClasses,
  mergeRootAttributes,
  parseHtmlAst,
  removeAttr,
  serializeHtmlAst,
  setAttr,
  walkElements,
  type ElementNode,
  type TemplateNode,
} from "./html-ast.ts";
import { ScopeRegistry } from "./scoped-css.ts";
import {
  assertSingleRootNode,
  attachSiblingCssIfPresent,
  attachSiblingCssToRootNode,
  renderSvgComponentNode,
} from "./svg-component.ts";
import { VirtualFileSystem } from "./vfs.ts";
import { filenameToTagName } from "./web-components.ts";

export { hasScriptWithSrc };

export interface SlotContext {
  defaultNodes: TemplateNode[];
  namedNodes?: Map<string, TemplateNode[]>;
}

export interface EvaluationState {
  context: TemplateContext;
  currentFile: string;
  sourceHtml: string;
  originalSource?: string;
  depth: number;
  slots?: SlotContext;
}

export type TagDirectiveHandler = (
  node: ElementNode,
  state: EvaluationState
) => Promise<TemplateNode[]>;

export class TemplateEngine {
  private config: ResolvedConfig;
  public vfs: VirtualFileSystem;
  public scopeRegistry: ScopeRegistry;
  public cssGraph: CssDependencyGraph;
  public generatedPageStyles: Map<string, string> = new Map();
  private cachedData: TemplateContext | null = null;
  private warnedUnknownTags: Set<string> = new Set();
  private tagHandlers: Map<string, TagDirectiveHandler> = new Map();

  constructor(config: ResolvedConfig) {
    this.config = config;
    this.vfs = new VirtualFileSystem(this.config.root, {
      nonComponentDirs: [
        this.config.pagesDir,
        this.config.dataDir,
        this.config.storageDir,
        this.config.layoutsDir,
        this.config.publicDir,
      ],
    });
    this.scopeRegistry = new ScopeRegistry();
    this.cssGraph = new CssDependencyGraph(this.config.root);
    this.registerBuiltInHandlers();
  }

  /**
   * Registers a template tag handler on the unified AST evaluator.
   * New compile-time tags automatically inherit balanced nesting, comment/script/style
   * isolation, quote-aware attributes, and `if="..."` conditional evaluation.
   */
  public registerTagHandler(tagName: string, handler: TagDirectiveHandler): void {
    this.tagHandlers.set(tagName.toLowerCase(), handler);
  }

  private registerBuiltInHandlers(): void {
    this.registerTagHandler("layout", (node, state) => this.handleLayoutNode(node, state));
    this.registerTagHandler("component", (node, state) => this.handleComponentNode(node, state));
    this.registerTagHandler("each", (node, state) => this.handleEachNode(node, state));
    this.registerTagHandler("if", (node, state) => this.handleDecisionNode(node, state));
    this.registerTagHandler("unless", (node, state) => this.handleDecisionNode(node, state));
    this.registerTagHandler("match", (node, state) => this.handleDecisionNode(node, state));
    this.registerTagHandler("class", (node, state) => this.handleClassNode(node, state));
  }

  public async loadData(options?: { cacheBust?: boolean }): Promise<TemplateContext> {
    if (this.cachedData && !options?.cacheBust) return this.cachedData;
    this.cachedData = await loadGlobalData(this.config, this.vfs, options);
    return this.cachedData;
  }

  public invalidateDataCache(): void {
    this.cachedData = null;
  }

  public invalidateCache(filePath?: string): void {
    this.cachedData = null;
    this.vfs.invalidateFile(filePath);
    this.scopeRegistry.clear();
    this.cssGraph.invalidate();
    this.generatedPageStyles.clear();
    this.warnedUnknownTags.clear();
  }

  public async renderPage(
    pageHtml: string,
    currentFile = "",
    pageContext?: { params?: Record<string, string>; props?: Record<string, unknown> } | TemplateContext
  ): Promise<string> {
    const data = await this.loadData();
    const context: TemplateContext = { ...data };

    if (pageContext) {
      if (pageContext.params !== undefined) context.params = pageContext.params;
      if (pageContext.props !== undefined) context.props = pageContext.props;
      for (const [k, v] of Object.entries(pageContext)) {
        if (k !== "params" && k !== "props" && k !== "env") {
          context[k] = v;
        }
      }
    }

    await this.cssGraph.analyze(this.vfs);
    const globalRoot = this.cssGraph.getGlobalRoot();
    if (globalRoot.conflicts.length > 1) {
      const relConflicts = globalRoot.conflicts.map((c) => relative(this.config.root, c));
      logWarn(
        `Multiple orphan global CSS roots detected: ${relConflicts.map((c) => `"${c}"`).join(", ")}. Please link them via @import in a single root file or co-locate them with a component/page.`,
        "Buntic Conflict Warning"
      );
    }

    let processedHtml = pageHtml;
    if (currentFile && currentFile.endsWith(".html")) {
      processedHtml = await attachSiblingCssIfPresent({
        templateHtml: processedHtml,
        templatePath: currentFile,
        siblingCssPath: currentFile.replace(/\.html$/, ".css"),
        kindLabel: "Page",
        config: this.config,
        vfs: this.vfs,
        cssGraph: this.cssGraph,
      });
    }

    const ast = parseHtmlAst(processedHtml);
    const evaluatedNodes = await this.evaluateNodes(ast, {
      context,
      currentFile,
      sourceHtml: processedHtml,
      originalSource: pageHtml,
      depth: 0,
    });
    assertNoStrayClassMarkers(evaluatedNodes, processedHtml, {
      filePath: currentFile || undefined,
      source: pageHtml,
      projectRoot: this.config.root,
    });

    let composed = serializeHtmlAst(evaluatedNodes);
    composed = await this.resolveWebComponents(composed, context);
    composed = await this.resolveCss(composed, currentFile);

    return composed;
  }

  public async resolveCss(
    html: string,
    currentFile = "",
    extraScopedRules: string[] = []
  ): Promise<string> {
    return resolvePageCss({
      html,
      currentFile,
      extraScopedRules,
      config: this.config,
      vfs: this.vfs,
      cssGraph: this.cssGraph,
      scopeRegistry: this.scopeRegistry,
      generatedPageStyles: this.generatedPageStyles,
    });
  }

  public async resolveWebComponents(
    html: string,
    context: TemplateContext = {}
  ): Promise<string> {
    return resolveWebComponentsInHtml({
      html,
      context,
      config: this.config,
      vfs: this.vfs,
      cssGraph: this.cssGraph,
      scopeRegistry: this.scopeRegistry,
      warnedUnknownTags: this.warnedUnknownTags,
      resolveTemplateFn: (raw, ctx, file) => this.evaluateTemplateFragment(raw, ctx, file),
    });
  }

  /**
   * Evaluates a template fragment (used by DSD Web Component templates) through the
   * unified AST evaluator without treating `<slot>` as a compile-time slot.
   */
  public async evaluateTemplateFragment(
    rawHtml: string,
    context: TemplateContext,
    currentFile: string
  ): Promise<string> {
    const ast = parseHtmlAst(rawHtml);
    const evaluated = await this.evaluateNodes(ast, {
      context,
      currentFile,
      sourceHtml: rawHtml,
      originalSource: rawHtml,
      depth: 0,
    });
    assertNoStrayClassMarkers(evaluated, rawHtml, {
      filePath: currentFile || undefined,
      source: rawHtml,
      projectRoot: this.config.root,
    });
    return serializeHtmlAst(evaluated);
  }

  public getUnusedWebComponents(): Array<{ tag: string; file: string }> {
    return this.vfs.registry.getUnusedComponents();
  }

  public assertNoWebComponentConflicts(): void {
    this.vfs.registry.assertNoConflicts();
  }

  public clearUsedWebComponents(): void {
    this.vfs.registry.clearUsed();
  }

  public resolveFilePath(rawSrc: string, currentFile: string, defaultDir: string): string {
    return this.vfs.resolvePath(rawSrc, currentFile, defaultDir);
  }

  private async getOriginalSource(filePath: string, fallbackHtml: string): Promise<string> {
    if (filePath && (this.vfs.hasFile(filePath) || existsSync(filePath))) {
      try {
        return await this.vfs.readText(filePath);
      } catch {
        return fallbackHtml;
      }
    }
    return fallbackHtml;
  }

  private async locateNode(node: ElementNode, state: EvaluationState) {
    const originalSource =
      state.originalSource ?? (await this.getOriginalSource(state.currentFile, state.sourceHtml));
    const { snippet, openTag } = getNodeSourceSlice(state.sourceHtml, node);
    return findSnippetLocation({
      source: originalSource,
      snippet,
      openTag,
      fallbackHtml: state.sourceHtml,
      fallbackOffset: node.start,
      filePath: state.currentFile || undefined,
    });
  }

  /**
   * Unified recursive AST evaluator: processes `if="..."` conditional attributes,
   * registered tag directives (`layout`, `component`, `each`, `if`, `unless`, `match`),
   * active compile-time `<slot>` substitution, and `{{ ... }}` interpolation in a single pass.
   */
  private getDiag(state: EvaluationState) {
    return {
      filePath: state.currentFile || undefined,
      source: state.originalSource,
      projectRoot: this.config.root,
    };
  }

  private async evaluateNodes(
    nodes: TemplateNode[],
    state: EvaluationState
  ): Promise<TemplateNode[]> {
    const output: TemplateNode[] = [];
    const diag = this.getDiag(state);

    for (const node of nodes) {
      if (node.type === "comment" || node.type === "doctype") {
        output.push(node);
        continue;
      }

      if (node.type === "text") {
        output.push({
          ...node,
          value: interpolateTemplate(node.value, state.context, { diag }),
        });
        continue;
      }

      // ElementNode:
      // 1. Evaluate conditional `if="..."` attribute before any tag handler
      if (
        node.tagLower !== "if" &&
        node.tagLower !== "unless" &&
        node.tagLower !== "match" &&
        hasAttr(node, "if")
      ) {
        const keep = evaluateConditionalAttr(node, state.context, state.sourceHtml, diag);
        if (!keep) {
          continue;
        }
      }

      // 2. Compile-time <slot> substitution when inside a <layout> or <component> frame
      if (node.tagLower === "slot" && state.slots !== undefined) {
        const slotResult = await this.handleSlotNode(node, state);
        output.push(...slotResult);
        continue;
      }

      // 3. Registered directive tag handlers
      const handler = this.tagHandlers.get(node.tagLower);
      if (handler) {
        const replaced = await handler(node, state);
        output.push(...replaced);
        continue;
      }

      // 4. Standard HTML / Custom Element: interpolate attributes, rawContent, and recurse children
      for (const attr of node.attrs) {
        if (attr.hasValue) {
          attr.value = interpolateTemplate(attr.value, state.context, { diag });
        }
      }

      if (node.rawContent !== undefined) {
        node.rawContent = interpolateTemplate(node.rawContent, state.context, {
          diag,
          ignoreSyntaxErrors: true,
          escapeHtml: false,
        });
      }

      if (node.children.length > 0) {
        const evaluatedChildren = await this.evaluateNodes(node.children, state);
        const { classTokens, remainingNodes } = extractClassMarkers(evaluatedChildren);
        if (classTokens) {
          const merged = mergeClasses(getAttr(node, "class"), classTokens);
          if (merged) setAttr(node, "class", merged);
        }
        node.children = remainingNodes;
      }

      output.push(node);
    }

    return output;
  }

  private async handleSlotNode(
    node: ElementNode,
    state: EvaluationState
  ): Promise<TemplateNode[]> {
    const slots = state.slots!;
    const rawName = getAttr(node, "name");
    const slotName = rawName
      ? interpolateTemplate(rawName, state.context, { diag: this.getDiag(state) }).trim()
      : "";

    if (slotName) {
      const named = slots.namedNodes?.get(slotName);
      if (named !== undefined) {
        return cloneNodes(named);
      }
      if (node.children.length > 0) {
        return this.evaluateNodes(node.children, state);
      }
      return [];
    }

    if (slots.defaultNodes.length > 0) {
      return cloneNodes(slots.defaultNodes);
    }

    if (node.children.length > 0) {
      return this.evaluateNodes(node.children, state);
    }

    return [];
  }

  private async handleDecisionNode(
    node: ElementNode,
    state: EvaluationState
  ): Promise<TemplateNode[]> {
    const diag = this.getDiag(state);
    const chosen = evaluateDecisionElement(node, state.context, state.sourceHtml, diag);
    if (chosen.length === 0) return [];
    return this.evaluateNodes(chosen, state);
  }

  private async handleClassNode(
    node: ElementNode,
    state: EvaluationState
  ): Promise<TemplateNode[]> {
    const diag = this.getDiag(state);
    const chosen = evaluateClassDecisionNodes(node, state.context, state.sourceHtml, diag);
    if (chosen.length === 0) return [];
    const evaluatedChosen = await this.evaluateNodes(chosen, state);
    assertNoStrayClassMarkers(evaluatedChosen, state.sourceHtml, diag);
    const tokens = extractClassTokensFromNodes(evaluatedChosen, node, state.sourceHtml, diag);
    if (!tokens) return [];
    return [createClassMarkerNode(node, tokens)];
  }

  private async handleLayoutNode(
    node: ElementNode,
    state: EvaluationState
  ): Promise<TemplateNode[]> {
    const diag = this.getDiag(state);
    const layoutProps: Record<string, unknown> = {};
    for (const attr of node.attrs) {
      const lower = attr.name.toLowerCase();
      if (attr.hasValue) {
        if (lower !== "src" && lower !== "if") {
          layoutProps[attr.name] = evaluateAttributeValue(attr.value, state.context, { diag });
        }
        attr.value = interpolateTemplate(attr.value, state.context, { diag });
      } else if (lower !== "src" && lower !== "if") {
        layoutProps[attr.name] = true;
      }
    }

    const layoutRawSrc = getAttr(node, "src");
    if (!layoutRawSrc) {
      node.children = await this.evaluateNodes(node.children, state);
      return [node];
    }

    const layoutFilePath = this.resolveFilePath(
      layoutRawSrc,
      state.currentFile,
      this.config.layoutsDir
    );

    if (!this.vfs.hasFile(layoutFilePath) && !existsSync(layoutFilePath)) {
      const location = await this.locateNode(node, state);
      const layoutsDirDisplay = formatTemplatePath(this.config.layoutsDir, this.config.root);
      throw new BunticTemplateError({
        message: `[Buntic] Layout not found: "${layoutRawSrc}" at ${layoutFilePath}`,
        location,
        projectRoot: this.config.root,
        resolvedTarget: layoutFilePath,
        hint: `Check that "${layoutRawSrc}" exists in "${layoutsDirDisplay}" or verify the relative path in <layout src="${layoutRawSrc}">.`,
      });
    }

    const layoutTemplate = await this.vfs.readText(layoutFilePath);
    const layoutAst = parseHtmlAst(layoutTemplate);

    // Discover named slots declared in the layout template
    const layoutSlotNames = new Set<string>();
    walkElements(layoutAst, (el) => {
      if (el.tagLower === "slot") {
        const name = getAttr(el, "name");
        if (name) layoutSlotNames.add(name);
      }
    });

    // Evaluate inner page/layout content in the caller's context and file path
    const evaluatedInner = await this.evaluateNodes(node.children, state);
    assertNoStrayClassMarkers(evaluatedInner, state.sourceHtml, diag);

    // Extract direct child elements targeting named layout slots (safe with nested same-tag elements
    // and never steals slots nested inside Web Components)
    const namedNodes = new Map<string, TemplateNode[]>();
    const defaultRawNodes: TemplateNode[] = [];

    for (const child of evaluatedInner) {
      if (child.type === "element" && hasAttr(child, "slot")) {
        const slotName = getAttr(child, "slot") ?? "";
        if (layoutSlotNames.has(slotName) && !namedNodes.has(slotName)) {
          namedNodes.set(slotName, trimBranchNodes(child.children));
          continue;
        }
      }
      defaultRawNodes.push(child);
    }

    const defaultNodes = trimBranchNodes(defaultRawNodes);

    const layoutContext: TemplateContext = {
      ...state.context,
      ...layoutProps,
      props: {
        ...((state.context.props as Record<string, unknown>) ?? {}),
        ...layoutProps,
      },
    };

    return this.evaluateNodes(layoutAst, {
      context: layoutContext,
      currentFile: layoutFilePath,
      sourceHtml: layoutTemplate,
      originalSource: layoutTemplate,
      depth: state.depth + 1,
      slots: { defaultNodes, namedNodes },
    });
  }

  private async handleEachNode(
    node: ElementNode,
    state: EvaluationState
  ): Promise<TemplateNode[]> {
    if (state.depth > 10) {
      console.warn("[Buntic] Maximum <each> recursion depth (10) reached.");
      return [node];
    }

    const attrs = attrsToRecord(node, "");

    // Separate direct fallback sub-blocks (<else>, <none>, <default>) from loop body
    const bodyNodes: TemplateNode[] = [];
    let elseNode: ElementNode | undefined;
    let noneNode: ElementNode | undefined;
    let defaultNode: ElementNode | undefined;

    for (const child of node.children) {
      if (child.type === "element") {
        if (child.tagLower === "else" && !elseNode) {
          elseNode = child;
          continue;
        }
        if (child.tagLower === "none" && !noneNode) {
          noneNode = child;
          continue;
        }
        if (child.tagLower === "default" && !defaultNode) {
          defaultNode = child;
          continue;
        }
      }
      bodyNodes.push(child);
    }

    const renderFallback = async (fallbackNode: ElementNode): Promise<TemplateNode[]> => {
      const trimmed = trimBranchNodes(cloneNodes(fallbackNode.children));
      if (trimmed.length === 0) return [];
      return this.evaluateNodes(trimmed, {
        ...state,
        depth: state.depth + 1,
      });
    };

    let items: unknown;
    let resolvedFilePath: string | undefined;

    if (attrs.src) {
      const srcVal = interpolateTemplate(attrs.src, state.context, { diag: this.getDiag(state) });
      const filePath = this.resolveFilePath(srcVal, state.currentFile, this.config.dataDir);
      resolvedFilePath = filePath;

      if (!this.vfs.hasFile(filePath) && !existsSync(filePath)) {
        const location = await this.locateNode(node, state);
        const existsInContext = getNestedValue(state.context, srcVal) !== undefined;
        const dataDirDisplay = formatTemplatePath(this.config.dataDir, this.config.root);
        let hint: string;
        if (existsInContext) {
          hint =
            `"${srcVal}" is available in the template context. ` +
            `Use <each in="${srcVal}"> to iterate context data, or provide a valid JSON file path (e.g. "${srcVal}.json").`;
        } else if (!srcVal.endsWith(".json")) {
          hint =
            `Use <each in="${srcVal}"> to iterate data from context, ` +
            `or include the ".json" extension if loading a file from "${dataDirDisplay}" (e.g. <each src="${srcVal}.json">).`;
        } else {
          hint = `Verify that "${srcVal}" exists in "${dataDirDisplay}" or check the relative path.`;
        }

        throw new BunticTemplateError({
          message: `[Buntic] <each> data file not found: "${srcVal}" at ${filePath}`,
          location,
          projectRoot: this.config.root,
          resolvedTarget: filePath,
          hint,
        });
      }

      try {
        items = await this.vfs.readJson(filePath);
      } catch (err: unknown) {
        const location = await this.locateNode(node, state);
        const ext = extname(filePath).toLowerCase();
        const relResolved = formatTemplatePath(filePath, this.config.root);
        const existsInContext = getNestedValue(state.context, srcVal) !== undefined;

        let hint: string;
        if (ext && ext !== ".json") {
          if (existsInContext) {
            hint =
              `Resolved file "${relResolved}" has extension "${ext}", not ".json".\n` +
              `"${srcVal}" is available in template context — use <each in="${srcVal}"> or point "src" to a .json file (e.g. <each src="${srcVal}.json">).`;
          } else {
            hint =
              `Resolved file "${relResolved}" has extension "${ext}", not ".json".\n` +
              `Use <each in="${srcVal}"> to iterate data from context, or point "src" to a .json file (e.g. <each src="${srcVal}.json">).`;
          }
        } else {
          hint = `Check that "${relResolved}" contains valid JSON syntax.`;
        }

        throw new BunticTemplateError({
          message: `[Buntic] Failed to parse JSON data file for <each src="${srcVal}">`,
          location,
          projectRoot: this.config.root,
          resolvedTarget: filePath,
          cause: err,
          hint,
        });
      }
    } else if (attrs.in) {
      items = getNestedValue(state.context, attrs.in);
    } else {
      const location = await this.locateNode(node, state);
      throw new BunticTemplateError({
        message: `[Buntic] <each> tag requires either a "src" or "in" attribute.`,
        location,
        projectRoot: this.config.root,
        hint: `Use <each src="data.json"> for a JSON file or <each in="items"> for a context variable.`,
      });
    }

    // Undefined / null context source with explicit <else> or <default> fallback
    if ((items === undefined || items === null) && (elseNode || defaultNode)) {
      return renderFallback((elseNode ?? defaultNode)!);
    }

    if (!Array.isArray(items)) {
      const location = await this.locateNode(node, state);
      const receivedType = items === null ? "null" : typeof items;
      let hint: string;
      if (attrs.in && items === undefined) {
        const availableKeys = Object.keys(state.context).filter((k) => k !== "env");
        const keysNote =
          availableKeys.length > 0
            ? ` Available top-level keys: ${availableKeys.join(", ")}.`
            : "";
        hint =
          `Context path "${attrs.in}" is undefined. Check the variable name (page loader data lives under "props.*") or add an <else> / <default> fallback inside <each>.${keysNote}`;
      } else {
        hint = `<each> expects an array, but "${attrs.src || attrs.in}" resolved to ${receivedType}.`;
      }

      throw new BunticTemplateError({
        message: `[Buntic] <each> source "${attrs.src || attrs.in}" did not resolve to an array (received ${receivedType}).`,
        location,
        projectRoot: this.config.root,
        resolvedTarget: resolvedFilePath,
        hint,
      });
    }

    // Empty array with optional <none> or <default> fallback
    if (items.length === 0) {
      const fallback = noneNode ?? defaultNode;
      return fallback ? renderFallback(fallback) : [];
    }

    const output: TemplateNode[] = [];
    for (let idx = 0; idx < items.length; idx++) {
      const entry = items[idx];
      let itemContext: TemplateContext = { ...state.context };

      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        itemContext = { ...itemContext, ...(entry as Record<string, unknown>) };
        if (attrs.as) {
          itemContext[attrs.as] = entry;
        }
      } else {
        if (attrs.as) {
          itemContext[attrs.as] = entry;
        }
        itemContext.item = entry;
        itemContext.this = entry;
      }

      if (itemContext.index === undefined) itemContext.index = idx;
      if (itemContext.index1 === undefined) itemContext.index1 = idx + 1;
      if (itemContext.first === undefined) itemContext.first = idx === 0;
      if (itemContext.last === undefined) itemContext.last = idx === items.length - 1;
      if (itemContext.count === undefined) itemContext.count = items.length;

      const renderedItemNodes = await this.evaluateNodes(cloneNodes(bodyNodes), {
        ...state,
        context: itemContext,
        depth: state.depth + 1,
      });

      if (idx > 0) {
        output.push({ type: "text", value: "\n", start: -1, end: -1 });
      }
      output.push(...renderedItemNodes);
    }

    return output;
  }

  private async handleComponentNode(
    node: ElementNode,
    state: EvaluationState
  ): Promise<TemplateNode[]> {
    if (state.depth > 10) {
      console.warn(
        "[Buntic] Maximum component recursion depth (10) reached. Check for circular component includes."
      );
      return [node];
    }

    // Interpolate caller attributes on <component ...> in the caller's context:
    // preserve typed values for component context props, and escape HTML for DOM forwarding
    const diag = this.getDiag(state);
    const typedProps: Record<string, unknown> = {};
    for (const attr of node.attrs) {
      if (attr.hasValue) {
        typedProps[attr.name] = evaluateAttributeValue(attr.value, state.context, { diag });
        attr.value = interpolateTemplate(attr.value, state.context, { diag });
      } else {
        typedProps[attr.name] = true;
      }
    }

    const props = attrsToRecord(node);
    const rawSrc = props.src;
    if (!rawSrc) {
      node.children = await this.evaluateNodes(node.children, state);
      return [node];
    }

    const compPath = this.resolveFilePath(rawSrc, state.currentFile, this.config.componentsDir);
    if (!this.vfs.hasFile(compPath) && !existsSync(compPath)) {
      const location = await this.locateNode(node, state);
      const compDirDisplay = formatTemplatePath(this.config.componentsDir, this.config.root);
      throw new BunticTemplateError({
        message: `[Buntic] Component not found: "${rawSrc}" at ${compPath}`,
        location,
        projectRoot: this.config.root,
        resolvedTarget: compPath,
        hint: `Check that "${rawSrc}" exists in "${compDirDisplay}" or verify the relative path in <component src="${rawSrc}">.`,
      });
    }

    const ext = extname(compPath).toLowerCase();

    // 1. Web Component alias (.ts/.js/.tsx/.jsx)
    if (ext === ".ts" || ext === ".js" || ext === ".tsx" || ext === ".jsx") {
      const customEl = await this.renderWebComponentAliasNode(node, compPath, rawSrc, state);
      return [customEl];
    }

    // 2. Inline SVG Component (.svg)
    if (ext === ".svg") {
      const svgRoot = await renderSvgComponentNode({
        compPath,
        incomingAttrs: node.attrs,
        config: this.config,
        vfs: this.vfs,
        cssGraph: this.cssGraph,
      });
      return [svgRoot];
    }

    // 3. Static HTML Component (.html)
    const rawCompTemplate = await this.vfs.readText(compPath);
    const compAst = parseHtmlAst(rawCompTemplate);

    // Enforce strict single root element for HTML components
    const rootNode = assertSingleRootNode({
      nodes: compAst,
      templatePath: compPath,
      rawSource: rawCompTemplate,
      projectRoot: this.config.root,
      kindLabel: "Component",
    });

    // Attach co-located sibling .css as leading <style scoped> inside root
    await attachSiblingCssToRootNode({
      rootNode,
      siblingCssPath: compPath.replace(/\.html$/i, ".css"),
      vfs: this.vfs,
      cssGraph: this.cssGraph,
    });

    // Detect variables explicitly referenced by the component before slot substitution
    const usedVars = extractReferencedVars(compAst);

    // Evaluate caller's slot children in caller's context and file path
    const rawEvaluatedChildren =
      node.children.length > 0
        ? await this.evaluateNodes(node.children, {
            ...state,
            depth: state.depth + 1,
          })
        : [];
    const { classTokens: componentClassTokens, remainingNodes: nonClassChildren } =
      extractClassMarkers(rawEvaluatedChildren);

    const compContext: TemplateContext = { ...state.context, ...typedProps };

    // Discover named slots declared in the component template
    const compSlotNames = new Set<string>();
    walkElements(compAst, (el) => {
      if (el.tagLower === "slot") {
        const name = getAttr(el, "name");
        if (name) {
          const resolvedName = interpolateTemplate(name, compContext, {
            diag: {
              filePath: compPath,
              source: rawCompTemplate,
              projectRoot: this.config.root,
            },
          }).trim();
          if (resolvedName) compSlotNames.add(resolvedName);
        }
      }
    });

    const namedNodes = new Map<string, TemplateNode[]>();
    const defaultRawNodes: TemplateNode[] = [];

    for (const child of nonClassChildren) {
      if (child.type === "element" && hasAttr(child, "slot")) {
        const slotName = (getAttr(child, "slot") ?? "").trim();
        if (compSlotNames.has(slotName)) {
          removeAttr(child, "slot");
          const existing = namedNodes.get(slotName) ?? [];
          if (existing.length > 0) {
            existing.push({ type: "text", value: "\n", start: -1, end: -1 });
          }
          existing.push(child);
          namedNodes.set(slotName, existing);
          continue;
        }
      }
      defaultRawNodes.push(child);
    }

    const evaluatedChildren =
      defaultRawNodes.length > 0 ? trimBranchNodes(defaultRawNodes) : [];

    const evaluatedCompNodes = await this.evaluateNodes(compAst, {
      context: compContext,
      currentFile: compPath,
      sourceHtml: rawCompTemplate,
      originalSource: rawCompTemplate,
      depth: state.depth + 1,
      slots: { defaultNodes: evaluatedChildren, namedNodes },
    });

    // Merge forwarded HTML attributes (class, style, id, role, data-*, aria-*) onto root
    const evaluatedRoot = evaluatedCompNodes.find(
      (n): n is ElementNode => n.type === "element"
    );
    if (evaluatedRoot) {
      mergeRootAttributes(evaluatedRoot, node.attrs, "html", usedVars);
      if (componentClassTokens) {
        const merged = mergeClasses(getAttr(evaluatedRoot, "class"), componentClassTokens);
        if (merged) setAttr(evaluatedRoot, "class", merged);
      }
    }

    return evaluatedCompNodes;
  }

  private async renderWebComponentAliasNode(
    node: ElementNode,
    compPath: string,
    rawSrc: string,
    state: EvaluationState
  ): Promise<ElementNode> {
    let tag: string | undefined = this.vfs.registry.getTagsForFile(compPath)[0];
    if (!tag) {
      let code: string | undefined;
      try {
        code = await this.vfs.readText(compPath);
      } catch {
        code = await Bun.file(compPath).text();
      }
      const registered = this.vfs.registry.registerFile(compPath, code);
      tag = registered[0];
    }
    if (!tag) {
      tag = filenameToTagName(compPath) || undefined;
    }

    if (!tag) {
      const location = await this.locateNode(node, state);
      throw new BunticTemplateError({
        message:
          `[Buntic] Could not determine Custom Element tag name for Web Component file "${rawSrc}". ` +
          `Ensure the filename follows kebab-case (e.g. "my-element.ts") or PascalCase (e.g. "MyElement.ts").`,
        location,
        projectRoot: this.config.root,
        resolvedTarget: compPath,
      });
    }

    const forwardedAttrs = node.attrs
      .filter((a) => a.name.toLowerCase() !== "src")
      .map((a) => ({ ...a }));

    const rawEvaluatedChildren =
      node.children.length > 0
        ? await this.evaluateNodes(node.children, {
            ...state,
            depth: state.depth + 1,
          })
        : [];
    const { classTokens: wcClassTokens, remainingNodes: nonClassChildren } =
      extractClassMarkers(rawEvaluatedChildren);
    const evaluatedChildren =
      nonClassChildren.length > 0 ? trimBranchNodes(nonClassChildren) : [];

    const customEl: ElementNode = {
      type: "element",
      tag,
      tagLower: tag.toLowerCase(),
      attrs: forwardedAttrs,
      selfClosing: false,
      isVoid: false,
      children: evaluatedChildren,
      start: node.start,
      openTagEnd: node.openTagEnd,
      end: node.end,
    };
    if (wcClassTokens) {
      const merged = mergeClasses(getAttr(customEl, "class"), wcClassTokens);
      if (merged) setAttr(customEl, "class", merged);
    }
    return customEl;
  }

  // ---------------------------------------------------------------------------
  // Public Backwards-Compatible Helpers
  // ---------------------------------------------------------------------------

  public async resolveEach(
    html: string,
    context: TemplateContext,
    currentFile: string,
    depth = 0
  ): Promise<string> {
    const ast = parseHtmlAst(html);
    const evaluated = await this.evaluateNodes(ast, {
      context,
      currentFile,
      sourceHtml: html,
      originalSource: await this.getOriginalSource(currentFile, html),
      depth,
    });
    return serializeHtmlAst(evaluated);
  }

  public async resolveComponents(
    html: string,
    context: TemplateContext,
    currentFile: string,
    depth = 0
  ): Promise<string> {
    const ast = parseHtmlAst(html);
    const evaluated = await this.evaluateNodes(ast, {
      context,
      currentFile,
      sourceHtml: html,
      originalSource: await this.getOriginalSource(currentFile, html),
      depth,
    });
    return serializeHtmlAst(evaluated);
  }

  public resolveConditionals(
    html: string,
    context: TemplateContext,
    currentFile = "",
    originalSource?: string
  ): string {
    return resolveConditionals(html, context, {
      filePath: currentFile || undefined,
      source: originalSource,
      projectRoot: this.config.root,
    });
  }

  public interpolate(html: string, context: TemplateContext): string {
    return interpolateTemplate(html, context);
  }
}
