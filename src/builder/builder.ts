import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { PageRouteInfo, ResolvedConfig } from "../types.ts";
import { setActivePhotoProcessor } from "../assets/get-image.ts";
import { mapWithConcurrency } from "../assets/image-processor.ts";
import { PhotoProcessor } from "../assets/photo-tag.ts";
import { parseMarkdown } from "../content/markdown.ts";
import { resolveAllRoutes } from "../router/routes.ts";
import { generateAtomXml, generateRss2Xml } from "../seo/feeds.ts";
import { SeoMetadataEngine } from "../seo/metadata.ts";
import { generateRobotsTxt } from "../seo/robots.ts";
import { generateSitemapXml } from "../seo/sitemap.ts";
import { TemplateEngine } from "../template/engine.ts";
import { getAttr, parseHtmlAst, serializeHtmlAst, type TemplateNode } from "../template/html-ast.ts";
import { logWarn } from "../utils/logger.ts";
import {
  assertNoPublicCollisions,
  detectPublicCollisions,
  getDirectoryFiles,
  type PublicCollision,
} from "./collisions.ts";

export {
  assertNoPublicCollisions,
  detectPublicCollisions,
  getDirectoryFiles,
  type PublicCollision,
};

export interface BuildResult {
  success: boolean;
  pagesCount: number;
  outputFiles: string[];
  durationMs: number;
}

export interface BuildOptions {
  cleanCache?: boolean;
}

export class Builder {
  private config: ResolvedConfig;
  private engine: TemplateEngine;
  private photoProcessor: PhotoProcessor;
  private seoEngine: SeoMetadataEngine;

  constructor(config: ResolvedConfig) {
    this.config = config;
    this.engine = new TemplateEngine(config);
    this.photoProcessor = new PhotoProcessor(config);
    this.seoEngine = new SeoMetadataEngine(
      config,
      this.photoProcessor.imageProcessor,
      this.photoProcessor.storageManager
    );
  }

  public async build(options: BuildOptions = {}): Promise<BuildResult> {
    const startTime = performance.now();

    if (options.cleanCache) {
      await this.photoProcessor.imageProcessor.cache.clean();
    }

    this.engine.assertNoWebComponentConflicts();
    this.engine.clearUsedWebComponents();

    if (!existsSync(this.config.pagesDir)) {
      throw new Error(`[Buntic] Pages directory not found at: ${this.config.pagesDir}`);
    }

    setActivePhotoProcessor(this.photoProcessor);
    try {
      const globalData = await this.engine.loadData();
      const routes = await resolveAllRoutes(this.config, globalData);

      if (routes.length === 0) {
        console.warn(`[Buntic] No HTML pages found in: ${this.config.pagesDir}`);
        return { success: true, pagesCount: 0, outputFiles: [], durationMs: 0 };
      }

      assertNoPublicCollisions(this.config, routes);
      this.prepareEmptyDir(this.config.outDir);

      const stagingDir = join(this.config.root, ".buntic-staging");
      this.prepareEmptyDir(stagingDir);

      const htmlRoutes = routes.filter((r) => !r.isEndpoint);
      const endpointRoutes = routes.filter((r) => r.isEndpoint);

      try {
        let outputFiles: string[] = [];
        if (htmlRoutes.length > 0) {
          const stagedEntrypoints = await this.stagePages(htmlRoutes, stagingDir);
          const bundled = await this.bundleStagedPages(stagedEntrypoints, stagingDir);
          outputFiles = bundled.outputFiles;
          await this.postProcessHtmlPages(htmlRoutes, bundled.emptyChunkNames);
        }

        for (const endpoint of endpointRoutes) {
          mkdirSync(dirname(endpoint.outputFilePath), { recursive: true });
          await Bun.write(endpoint.outputFilePath, endpoint.endpointBody ?? "");
          outputFiles.push(endpoint.outputFilePath);
        }

        if (existsSync(this.config.publicDir)) {
          cpSync(this.config.publicDir, this.config.outDir, { recursive: true });
        }

        await this.emitProcessedAssets();
        await this.emitSeoArtifacts(htmlRoutes);
        this.warnUnusedWebComponents();

        return {
          success: true,
          pagesCount: routes.length,
          outputFiles,
          durationMs: Math.round(performance.now() - startTime),
        };
      } finally {
        if (existsSync(stagingDir)) {
          rmSync(stagingDir, { recursive: true, force: true });
        }
      }
    } finally {
      setActivePhotoProcessor(null);
    }
  }

  private prepareEmptyDir(dir: string): void {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
    mkdirSync(dir, { recursive: true });
  }

  private async stagePages(routes: PageRouteInfo[], stagingDir: string): Promise<string[]> {
    const stagedEntrypoints: string[] = [];

    for (const route of routes) {
      const rawContent = await Bun.file(route.templateFilePath).text();
      let pageInputHtml = rawContent;
      if (route.templateFilePath.endsWith(".md")) {
        const md = parseMarkdown(rawContent, { filePath: route.templateFilePath });
        const layoutSrc = typeof md.data.layout === "string" ? md.data.layout : undefined;
        pageInputHtml = layoutSrc
          ? `<layout src="${layoutSrc}">${md.html}</layout>`
          : `<!doctype html><html><head><meta charset="utf-8"></head><body>${md.html}</body></html>`;
      }
      let rendered = await this.engine.renderPage(pageInputHtml, route.templateFilePath, {
        params: route.params,
        props: route.props,
      });

      if (this.config.cssStrategy === "external") {
        for (const [relPath, cssContent] of this.engine.generatedPageStyles.entries()) {
          if (!relPath.startsWith("/")) {
            const stagedCssPath = join(stagingDir, relPath);
            mkdirSync(dirname(stagedCssPath), { recursive: true });
            await Bun.write(stagedCssPath, cssContent);
          }
        }
      }

      const relStagedPath = relative(this.config.outDir, route.outputFilePath);
      const stagedPath = join(stagingDir, relStagedPath);
      mkdirSync(dirname(stagedPath), { recursive: true });

      rendered = this.normalizeRootPaths(rendered, stagedPath, stagingDir);
      await Bun.write(stagedPath, rendered);
      stagedEntrypoints.push(stagedPath);
    }

    return stagedEntrypoints;
  }

  private async bundleStagedPages(
    stagedEntrypoints: string[],
    stagingDir: string
  ): Promise<{ outputFiles: string[]; emptyChunkNames: Set<string> }> {
    const publicBase =
      this.config.base && this.config.base !== "/"
        ? `${this.config.base.replace(/\/+$/, "")}/`
        : "/";

    const buildResult = await Bun.build({
      entrypoints: stagedEntrypoints,
      outdir: this.config.outDir,
      root: stagingDir,
      publicPath: publicBase,
      minify: this.config.minify,
      naming: {
        chunk: "assets/chunks/[dir]/[name]-[hash].[ext]",
        asset: "assets/chunks/[name]-[hash].[ext]",
        entry: "[dir]/[name].[ext]",
      },
      external: ["/*"],
    });

    if (!buildResult.success) {
      for (const log of buildResult.logs) {
        console.error(log);
      }
      throw new Error("[Buntic] Bun.build bundling failed.");
    }

    const outputFiles: string[] = [];
    const emptyChunkNames = new Set<string>();

    for (const out of buildResult.outputs) {
      if (out.path.endsWith(".js") && (out.size === 0 || (await out.text()).trim() === "")) {
        if (existsSync(out.path)) {
          rmSync(out.path, { force: true });
        }
        emptyChunkNames.add(basename(out.path));
        continue;
      }
      outputFiles.push(out.path);
    }

    return { outputFiles, emptyChunkNames };
  }

  private stripEmptyChunkScripts(html: string, emptyChunkNames: Set<string>): string {
    if (emptyChunkNames.size === 0) return html;
    const ast = parseHtmlAst(html);

    const filterNodes = (nodes: TemplateNode[]): TemplateNode[] => {
      const out: TemplateNode[] = [];
      for (const node of nodes) {
        if (node.type === "element") {
          if (node.tagLower === "script") {
            const src = getAttr(node, "src");
            if (src) {
              const cleanSrc = src.split(/[?#]/)[0] || "";
              if (emptyChunkNames.has(basename(cleanSrc))) {
                continue;
              }
            }
          }
          if (node.children.length > 0) {
            node.children = filterNodes(node.children);
          }
        }
        out.push(node);
      }
      return out;
    };

    return serializeHtmlAst(filterNodes(ast));
  }

  private async postProcessHtmlPages(
    routes: PageRouteInfo[],
    emptyChunkNames: Set<string> = new Set()
  ): Promise<void> {
    await mapWithConcurrency(routes, 4, async (route) => {
      if (!existsSync(route.outputFilePath)) return;

      let html = await Bun.file(route.outputFilePath).text();
      html = this.stripEmptyChunkScripts(html, emptyChunkNames);
      html = await this.photoProcessor.processHtml(html, route.templateFilePath);
      html = await this.seoEngine.processSeo(html, {
        templatePath: route.templateFilePath,
        urlPath: route.urlPath,
        routeSeo: route.seo,
      });

      await Bun.write(route.outputFilePath, html);
    });
  }

  private async emitProcessedAssets(): Promise<void> {
    const allEmitted = [
      ...this.photoProcessor.emittedAssets.values(),
      ...this.seoEngine.emittedAssets.values(),
    ];
    for (const asset of allEmitted) {
      const fullOut = join(this.config.outDir, asset.outputPath);
      mkdirSync(dirname(fullOut), { recursive: true });
      await Bun.write(fullOut, asset.bytes);
    }
  }

  private async emitSeoArtifacts(routes: PageRouteInfo[]): Promise<void> {
    const sitemapXml = generateSitemapXml(routes, this.config);
    if (sitemapXml) {
      await Bun.write(join(this.config.outDir, "sitemap.xml"), sitemapXml);
    }

    const robotsTxt = generateRobotsTxt(this.config);
    if (robotsTxt) {
      await Bun.write(join(this.config.outDir, "robots.txt"), robotsTxt);
    }

    const rssXml = generateRss2Xml(routes, this.config);
    if (rssXml) {
      const rssFilename =
        typeof this.config.feeds?.rss === "string" ? this.config.feeds.rss : "rss.xml";
      await Bun.write(join(this.config.outDir, rssFilename), rssXml);
    }

    const atomXml = generateAtomXml(routes, this.config);
    if (atomXml) {
      const atomFilename =
        typeof this.config.feeds?.atom === "string" ? this.config.feeds.atom : "atom.xml";
      await Bun.write(join(this.config.outDir, atomFilename), atomXml);
    }
  }

  private warnUnusedWebComponents(): void {
    const unused = this.engine.getUnusedWebComponents();
    for (const item of unused) {
      logWarn(
        `Web Component "<${item.tag}>" (${relative(this.config.root, item.file)}) is registered but not used in any page.`
      );
    }
  }

  private normalizeRootPaths(html: string, stagedFilePath: string, stagingDir?: string): string {
    const fromDir = dirname(stagedFilePath);
    return html.replace(/(href|src)=["']\/([^"']+)["']/gi, (match, attr, path) => {
      if (
        path.startsWith("/") ||
        path.startsWith("http:") ||
        path.startsWith("https:") ||
        path.startsWith("_buntic") ||
        path.startsWith("assets/images/") ||
        path.startsWith("assets/seo/")
      ) {
        return match;
      }
      const targetInRoot = join(this.config.root, path);
      if (existsSync(targetInRoot)) {
        let rel = relative(fromDir, targetInRoot);
        if (!rel.startsWith(".")) rel = "./" + rel;
        return `${attr}="${rel}"`;
      }
      const targetInSrc = join(this.config.root, "src", path);
      if (existsSync(targetInSrc)) {
        let rel = relative(fromDir, targetInSrc);
        if (!rel.startsWith(".")) rel = "./" + rel;
        return `${attr}="${rel}"`;
      }
      if (stagingDir) {
        const targetInStaging = join(stagingDir, path);
        if (existsSync(targetInStaging)) {
          let rel = relative(fromDir, targetInStaging);
          if (!rel.startsWith(".")) rel = "./" + rel;
          return `${attr}="${rel}"`;
        }
      }
      return match;
    });
  }
}
