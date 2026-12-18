import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ResolvedConfig, PageSeo, SeoImageConfig } from "../types.ts";
import { ImageProcessor, type ProcessedVariant } from "../assets/image-processor.ts";
import { StorageManager } from "../storage/loader.ts";
import type { EmittedAsset } from "../assets/photo-tag.ts";
import {
  attrsToRecord,
  parseHtmlAst,
  serializeHtmlAst,
  type ElementNode,
  type TemplateNode,
} from "../template/html-ast.ts";
import { escapeHtml, injectIntoHead } from "../utils/html.ts";
import { getErrorMessage, logWarn } from "../utils/logger.ts";
import { resolveLocalAssetPath } from "../utils/paths.ts";

export interface HeadSeoData {
  title?: string;
  description?: string;
  image?: string;
  imageAlt?: string;
  imageWidth?: number;
  imageHeight?: number;
  url?: string;
  type?: string;
  twitterCard?: string;
  twitterSite?: string;
  siteName?: string;
  locale?: string;
  robots?: string;
  publishedTime?: string;
  modifiedTime?: string;
  author?: string;
  tags?: string[];
}

export class SeoMetadataEngine {
  private config: ResolvedConfig;
  private imageProcessor: ImageProcessor;
  private storageManager: StorageManager;
  public emittedAssets: Map<string, EmittedAsset> = new Map();

  constructor(
    config: ResolvedConfig,
    imageProcessor?: ImageProcessor,
    storageManager?: StorageManager
  ) {
    this.config = config;
    this.imageProcessor = imageProcessor || new ImageProcessor(config);
    this.storageManager = storageManager || new StorageManager(config);
  }

  public parseSeoTag(html: string): { seo: PageSeo | null; cleanHtml: string } {
    const ast = parseHtmlAst(html);
    let foundNode: ElementNode | null = null;

    const stripFirstSeo = (nodes: TemplateNode[]): TemplateNode[] => {
      const out: TemplateNode[] = [];
      for (const node of nodes) {
        if (!foundNode && node.type === "element" && node.tagLower === "seo") {
          foundNode = node;
          if (node.unclosed && node.children.length > 0) {
            out.push(...node.children);
          }
          continue;
        }
        if (node.type === "element" && node.children.length > 0) {
          node.children = stripFirstSeo(node.children);
        }
        out.push(node);
      }
      return out;
    };

    const cleanedAst = stripFirstSeo(ast);
    if (!foundNode) {
      return { seo: null, cleanHtml: html };
    }

    const attrs = attrsToRecord(foundNode, "");
    const cleanHtml = serializeHtmlAst(cleanedAst);

    let imageConfig: string | SeoImageConfig | undefined = attrs.image;
    const optimizeImage = attrs["optimize-image"] === "false" ? false : undefined;
    const imageAlt = attrs["image-alt"] || attrs.imageAlt;
    if (attrs["image-key"] || attrs.key) {
      imageConfig = {
        key: attrs["image-key"] || attrs.key,
        storage: attrs["image-storage"] || attrs.storage,
        alt: imageAlt,
        optimize: optimizeImage,
      };
    } else if (typeof imageConfig === "string" && (imageAlt || optimizeImage === false)) {
      imageConfig = {
        src: imageConfig,
        alt: imageAlt,
        optimize: optimizeImage,
      };
    }

    const rawCard = attrs["twitter-card"] || attrs.twitterCard;
    const twitterCard: PageSeo["twitterCard"] =
      rawCard === "summary" || rawCard === "summary_large_image" ? rawCard : undefined;

    const seo: PageSeo = {
      title: attrs.title,
      description: attrs.description,
      image: imageConfig,
      url: attrs.url,
      type: attrs.type,
      twitterCard,
      siteName: attrs["site-name"] || attrs.siteName,
      locale: attrs.locale,
      noindex: attrs.noindex === "true" || attrs.noindex === "",
      nofollow: attrs.nofollow === "true" || attrs.nofollow === "",
      robots: attrs.robots,
      publishedTime: attrs["published-time"] || attrs.publishedTime,
      modifiedTime: attrs["modified-time"] || attrs.modifiedTime,
      author: attrs.author,
    };

    return { seo, cleanHtml };
  }

  public async processSeo(
    html: string,
    options: {
      templatePath: string;
      urlPath: string;
      routeSeo?: PageSeo;
    }
  ): Promise<string> {
    const { templatePath, urlPath, routeSeo } = options;

    // 1. Extract <seo> tag from HTML if present
    const { seo: tagSeo, cleanHtml } = this.parseSeoTag(html);

    // 2. Cascade hierarchy: Config.site -> Tag in Layout/Page -> route.seo
    const baseTitle = this.config.site?.title;
    const baseDescription = this.config.site?.description;
    const baseImage = this.config.site?.defaultOgImage;

    const mergedTitle = routeSeo?.title || tagSeo?.title || baseTitle;
    const mergedDescription = routeSeo?.description || tagSeo?.description || baseDescription;
    const rawImage = routeSeo?.image || tagSeo?.image || baseImage;
    const pageType = routeSeo?.type || tagSeo?.type || "website";
    const twitterCard = routeSeo?.twitterCard || tagSeo?.twitterCard || "summary_large_image";
    const siteName = routeSeo?.siteName || tagSeo?.siteName || this.config.site?.siteName;
    const locale = routeSeo?.locale || tagSeo?.locale || this.config.site?.locale;
    const twitterSite = this.config.site?.twitterHandle;

    let robotsMeta = routeSeo?.robots || tagSeo?.robots;
    if (!robotsMeta) {
      const noindex = routeSeo?.noindex || tagSeo?.noindex;
      const nofollow = routeSeo?.nofollow || tagSeo?.nofollow;
      if (noindex || nofollow) {
        robotsMeta = [noindex ? "noindex" : "index", nofollow ? "nofollow" : "follow"].join(", ");
      }
    }

    const toIso = (val?: string | Date): string | undefined => {
      if (!val) return undefined;
      if (val instanceof Date) return isNaN(val.getTime()) ? undefined : val.toISOString();
      return val;
    };
    const publishedTime = toIso(routeSeo?.publishedTime ?? tagSeo?.publishedTime);
    const modifiedTime = toIso(routeSeo?.modifiedTime ?? tagSeo?.modifiedTime);
    const author = routeSeo?.author || tagSeo?.author;
    const tags = routeSeo?.tags || tagSeo?.tags;

    const siteBaseUrl = this.config.site?.url ? this.config.site.url.replace(/\/+$/, "") : "";
    const canonicalUrl = siteBaseUrl
      ? `${siteBaseUrl}${urlPath === "/" ? "" : urlPath}`
      : urlPath;

    // 3. Process social image if specified
    let finalImageUrl: string | undefined;
    let imgWidth: number | undefined;
    let imgHeight: number | undefined;
    const imageAlt =
      typeof rawImage === "object" && rawImage !== null ? rawImage.alt : undefined;

    if (rawImage) {
      try {
        const processed = await this.resolveAndProcessSocialImage(
          rawImage,
          templatePath
        );
        if (processed) {
          finalImageUrl = processed.url;
          imgWidth = processed.width;
          imgHeight = processed.height;
        }
      } catch (err: unknown) {
        logWarn(
          `Failed to process social image in "${templatePath}": ${getErrorMessage(err)}`,
          "Buntic SEO Warning"
        );
      }
    }

    // 4. Generate meta tags
    const metaTags = this.generateMetaTagsHtml({
      title: mergedTitle,
      description: mergedDescription,
      image: finalImageUrl,
      imageAlt,
      imageWidth: imgWidth,
      imageHeight: imgHeight,
      url: canonicalUrl,
      type: pageType,
      twitterCard,
      twitterSite,
      siteName,
      locale,
      robots: robotsMeta,
      publishedTime,
      modifiedTime,
      author,
      tags,
    });

    // 5. Inject into <head>
    return injectIntoHead(cleanHtml, metaTags, "prepend");
  }

  private emitSocialVariant(variant: ProcessedVariant, siteBaseUrl: string) {
    const outFileName = `assets/seo/${variant.hash}.webp`;
    const localUrl = `/${outFileName}`;
    this.emittedAssets.set(localUrl, {
      outputPath: outFileName,
      url: localUrl,
      bytes: variant.bytes,
    });

    return {
      url: siteBaseUrl ? `${siteBaseUrl}${localUrl}` : localUrl,
      width: variant.width,
      height: variant.height,
    };
  }

  private async resolveAndProcessSocialImage(
    imageConfig: string | SeoImageConfig,
    templatePath: string
  ): Promise<{ url: string; width: number; height: number } | null> {
    const siteBaseUrl = this.config.site?.url ? this.config.site.url.replace(/\/+$/, "") : "";

    let key: string | undefined;
    let storage: string | undefined;
    let src: string | undefined;
    let optimize = true;

    if (typeof imageConfig === "string") {
      if (imageConfig.startsWith("http://") || imageConfig.startsWith("https://")) {
        return { url: imageConfig, width: 1200, height: 630 };
      }
      src = imageConfig;
    } else {
      key = imageConfig.key;
      storage = imageConfig.storage;
      src = imageConfig.src;
      if (imageConfig.optimize === false) {
        optimize = false;
      }
    }

    if (key) {
      const asset = await this.storageManager.fetchAsset(key, storage);
      const storageName = storage || this.storageManager.getDefaultStorageName() || "storage";

      const variant = await this.imageProcessor.processSocialImage({
        bytes: asset.bytes,
        namespace: storageName,
        keyOrPath: key,
        etagOrMtime: asset.etag,
      });

      return this.emitSocialVariant(variant, siteBaseUrl);
    }

    if (src) {
      if (src.startsWith("http://") || src.startsWith("https://")) {
        return { url: src, width: 1200, height: 630 };
      }

      // Passthrough pre-built images when optimize: false
      if (!optimize) {
        const publicCandidate = src.startsWith("/")
          ? join(this.config.publicDir, src.slice(1))
          : null;
        const passthroughPath =
          publicCandidate && existsSync(publicCandidate)
            ? publicCandidate
            : resolveLocalAssetPath(this.config, src, templatePath);
        let width = 1200;
        let height = 630;
        if (existsSync(passthroughPath)) {
          try {
            const bytes = await Bun.file(passthroughPath).bytes();
            const meta = await this.imageProcessor.getMetadata(bytes);
            width = meta.width;
            height = meta.height;
          } catch {
            // Keep default 1200x630 fallback if metadata cannot be read
          }
        }
        const finalUrl = src.startsWith("/")
          ? siteBaseUrl
            ? `${siteBaseUrl}${src}`
            : src
          : src;
        return { url: finalUrl, width, height };
      }

      const localPath = resolveLocalAssetPath(this.config, src, templatePath);
      if (!existsSync(localPath)) {
        return null;
      }

      const stats = statSync(localPath);
      const bytes = await Bun.file(localPath).bytes();

      const variant = await this.imageProcessor.processSocialImage({
        bytes,
        namespace: "local",
        keyOrPath: localPath,
        etagOrMtime: `${stats.mtimeMs}-${stats.size}`,
      });

      return this.emitSocialVariant(variant, siteBaseUrl);
    }

    return null;
  }

  private generateMetaTagsHtml(data: HeadSeoData): string {
    const lines: string[] = [];

    if (data.title) {
      lines.push(`    <title>${escapeHtml(data.title)}</title>`);
      lines.push(`    <meta property="og:title" content="${escapeHtml(data.title)}">`);
      lines.push(`    <meta name="twitter:title" content="${escapeHtml(data.title)}">`);
    }

    if (data.description) {
      lines.push(`    <meta name="description" content="${escapeHtml(data.description)}">`);
      lines.push(`    <meta property="og:description" content="${escapeHtml(data.description)}">`);
      lines.push(`    <meta name="twitter:description" content="${escapeHtml(data.description)}">`);
    }

    if (data.url) {
      lines.push(`    <link rel="canonical" href="${escapeHtml(data.url)}">`);
      lines.push(`    <meta property="og:url" content="${escapeHtml(data.url)}">`);
    }

    if (data.type) {
      lines.push(`    <meta property="og:type" content="${escapeHtml(data.type)}">`);
    }

    if (data.siteName) {
      lines.push(`    <meta property="og:site_name" content="${escapeHtml(data.siteName)}">`);
    }

    if (data.locale) {
      lines.push(`    <meta property="og:locale" content="${escapeHtml(data.locale)}">`);
    }

    if (data.robots) {
      lines.push(`    <meta name="robots" content="${escapeHtml(data.robots)}">`);
    }

    if (data.publishedTime) {
      lines.push(
        `    <meta property="article:published_time" content="${escapeHtml(data.publishedTime)}">`
      );
    }

    if (data.modifiedTime) {
      lines.push(
        `    <meta property="article:modified_time" content="${escapeHtml(data.modifiedTime)}">`
      );
    }

    if (data.author) {
      lines.push(`    <meta property="article:author" content="${escapeHtml(data.author)}">`);
    }

    if (data.tags && data.tags.length > 0) {
      for (const tag of data.tags) {
        lines.push(`    <meta property="article:tag" content="${escapeHtml(tag)}">`);
      }
    }

    if (data.image) {
      lines.push(`    <meta property="og:image" content="${escapeHtml(data.image)}">`);
      if (data.imageWidth) {
        lines.push(`    <meta property="og:image:width" content="${data.imageWidth}">`);
      }
      if (data.imageHeight) {
        lines.push(`    <meta property="og:image:height" content="${data.imageHeight}">`);
      }
      if (data.imageAlt) {
        lines.push(`    <meta property="og:image:alt" content="${escapeHtml(data.imageAlt)}">`);
      }
      lines.push(`    <meta name="twitter:image" content="${escapeHtml(data.image)}">`);
      if (data.imageAlt) {
        lines.push(`    <meta name="twitter:image:alt" content="${escapeHtml(data.imageAlt)}">`);
      }
    }

    if (data.twitterCard) {
      lines.push(`    <meta name="twitter:card" content="${escapeHtml(data.twitterCard)}">`);
    }

    if (data.twitterSite) {
      lines.push(`    <meta name="twitter:site" content="${escapeHtml(data.twitterSite)}">`);
    }

    return lines.join("\n");
  }
}
