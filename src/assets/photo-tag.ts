import { existsSync, statSync } from "node:fs";
import type { ResolvedConfig } from "../types.ts";
import { ImageProcessor, type ImageFormat, type ProcessedVariant } from "./image-processor.ts";
import { StorageManager } from "../storage/loader.ts";
import {
  attrsToRecord,
  parseHtmlAst,
  serializeHtmlAst,
  serializeHtmlNode,
  type ElementNode,
  type TemplateNode,
} from "../template/html-ast.ts";
import { escapeHtml, parseHtmlAttributes } from "../utils/html.ts";
import { resolveLocalAssetPath } from "../utils/paths.ts";

export interface EmittedAsset {
  outputPath: string; // e.g. "assets/images/[hash].webp"
  url: string;        // e.g. "/assets/images/[hash].webp"
  bytes: Uint8Array;
  contentType?: string;
}

export interface GetImageOptions {
  src?: string;
  key?: string;
  storage?: string;
  width?: number;
  height?: number;
  widths?: number[];
  format?: ImageFormat;
  quality?: number;
  fit?: "fill" | "inside";
  placeholder?: "blur" | "none";
  templatePath?: string;
}

export interface GetImageVariant {
  src: string;
  width: number;
  height: number;
  format: ImageFormat;
}

export interface GetImageResult {
  src: string;
  width: number;
  height: number;
  format: ImageFormat;
  srcset?: string;
  placeholder?: string;
  variants: GetImageVariant[];
}

const RESERVED_PHOTO_ATTRS = new Set([
  "src",
  "key",
  "storage",
  "widths",
  "sizes",
  "width",
  "height",
  "loading",
  "decoding",
  "alt",
  "quality",
  "format",
  "fit",
  "placeholder",
]);

export class PhotoProcessor {
  private config: ResolvedConfig;
  public imageProcessor: ImageProcessor;
  public storageManager: StorageManager;
  public emittedAssets: Map<string, EmittedAsset> = new Map();

  constructor(config: ResolvedConfig) {
    this.config = config;
    this.imageProcessor = new ImageProcessor(config);
    this.storageManager = new StorageManager(config);
  }

  public parseAttributes(attrString: string): Record<string, string> {
    return parseHtmlAttributes(attrString, "");
  }

  public async processHtml(html: string, templatePath: string): Promise<string> {
    const ast = parseHtmlAst(html);
    let modified = false;

    const transformNodes = async (nodes: TemplateNode[]): Promise<TemplateNode[]> => {
      const output: TemplateNode[] = [];

      for (const node of nodes) {
        if (node.type !== "element") {
          output.push(node);
          continue;
        }

        if (node.tagLower === "photo") {
          const attrs = attrsToRecord(node, "");
          const src = attrs.src;
          const key = attrs.key;
          const storage = attrs.storage;

          if (!src && !key) {
            throw new Error(
              `[Buntic Error] <photo> tag must have a "src" (for local files) or a "key" (for remote storage) in "${templatePath}".\n` +
                `  Found: ${serializeHtmlNode(node)}`
            );
          }

          const widths = attrs.widths
            ? attrs.widths
                .split(",")
                .map((w) => parseInt(w.trim(), 10))
                .filter((w) => !isNaN(w) && w > 0)
            : undefined;
          const quality = attrs.quality ? parseInt(attrs.quality, 10) : undefined;
          const format =
            attrs.format === "jpeg" ||
            attrs.format === "png" ||
            attrs.format === "webp" ||
            attrs.format === "avif"
              ? attrs.format
              : "webp";
          const fit = attrs.fit === "fill" || attrs.fit === "inside" ? attrs.fit : "inside";

          const { variants, sourceBytes } = await this.resolveVariantsWithBytes({
            src,
            key,
            storage,
            widths,
            format,
            quality: quality && !isNaN(quality) ? quality : undefined,
            fit,
            templatePath,
          });

          for (const variant of variants) {
            const outFileName = `assets/images/${variant.hash}.${variant.format}`;
            const url = `/${outFileName}`;
            this.emittedAssets.set(url, {
              outputPath: outFileName,
              url,
              bytes: variant.bytes,
              contentType: `image/${variant.format}`,
            });
          }

          let placeholderUrl: string | undefined;
          if (attrs.placeholder === "blur") {
            placeholderUrl = await this.imageProcessor.generatePlaceholder(sourceBytes);
          }

          const replacementImg = this.buildImgTag(variants, attrs, widths, placeholderUrl);
          output.push(...parseHtmlAst(replacementImg));
          if (node.unclosed && node.children.length > 0) {
            output.push(...(await transformNodes(node.children)));
          }
          modified = true;
          continue;
        }

        if (node.children.length > 0) {
          node.children = await transformNodes(node.children);
        }
        output.push(node);
      }

      return output;
    };

    const transformed = await transformNodes(ast);
    return modified ? serializeHtmlAst(transformed) : html;
  }

  public async getImage(options: GetImageOptions): Promise<GetImageResult> {
    const {
      src,
      key,
      storage,
      width,
      height,
      widths,
      format = "webp",
      quality,
      fit = "inside",
      placeholder = "none",
      templatePath = this.config.pagesDir,
    } = options;

    if (!src && !key) {
      throw new Error(`[Buntic Error] getImage() requires either "src" or "key".`);
    }

    let variants: ProcessedVariant[];
    let sourceBytes: Uint8Array;

    if (widths && widths.length > 0) {
      const resolved = await this.resolveVariantsWithBytes({
        src,
        key,
        storage,
        widths,
        format,
        quality,
        fit,
        templatePath,
      });
      variants = resolved.variants;
      sourceBytes = resolved.sourceBytes;
    } else {
      const resolved = await this.resolveSingleWithBytes({
        src,
        key,
        storage,
        width,
        height,
        format,
        quality,
        fit,
        templatePath,
      });
      variants = [resolved.variant];
      sourceBytes = resolved.sourceBytes;
    }

    const mappedVariants: GetImageVariant[] = variants.map((variant) => {
      const outFileName = `assets/images/${variant.hash}.${variant.format}`;
      const url = `/${outFileName}`;
      this.emittedAssets.set(url, {
        outputPath: outFileName,
        url,
        bytes: variant.bytes,
        contentType: `image/${variant.format}`,
      });
      return {
        src: url,
        width: variant.width,
        height: variant.height,
        format: variant.format,
      };
    });

    const main = mappedVariants[mappedVariants.length - 1];
    const srcset =
      mappedVariants.length > 1
        ? mappedVariants.map((v) => `${v.src} ${v.width}w`).join(", ")
        : undefined;
    const placeholderUrl =
      placeholder === "blur" ? await this.imageProcessor.generatePlaceholder(sourceBytes) : undefined;

    return {
      src: main.src,
      width: main.width,
      height: main.height,
      format: main.format,
      srcset,
      placeholder: placeholderUrl,
      variants: mappedVariants,
    };
  }

  private async loadSourceBytes(options: {
    src?: string;
    key?: string;
    storage?: string;
    templatePath: string;
  }): Promise<{ bytes: Uint8Array; namespace: string; keyOrPath: string; etagOrMtime?: string | number }> {
    const { src, key, storage, templatePath } = options;

    if (key) {
      const asset = await this.storageManager.fetchAsset(key, storage);
      const storageName = storage || this.storageManager.getDefaultStorageName() || "storage";
      return {
        bytes: asset.bytes,
        namespace: storageName,
        keyOrPath: key,
        etagOrMtime: asset.etag,
      };
    }

    const localPath = resolveLocalAssetPath(this.config, src!, templatePath);
    if (!existsSync(localPath)) {
      throw new Error(
        `[Buntic Error] Local image file "${src}" referenced in <photo>/getImage() not found.\n` +
          `  Looked in: "${localPath}"\n` +
          `  Referenced in: "${templatePath}"`
      );
    }

    const stats = statSync(localPath);
    const bytes = await Bun.file(localPath).bytes();
    return {
      bytes,
      namespace: "local",
      keyOrPath: localPath,
      etagOrMtime: `${stats.mtimeMs}-${stats.size}`,
    };
  }

  private async resolveSingleWithBytes(options: {
    src?: string;
    key?: string;
    storage?: string;
    width?: number;
    height?: number;
    format?: ImageFormat;
    quality?: number;
    fit?: "fill" | "inside";
    templatePath: string;
  }): Promise<{ variant: ProcessedVariant; sourceBytes: Uint8Array }> {
    const loaded = await this.loadSourceBytes(options);
    const variant = await this.imageProcessor.processImage({
      bytes: loaded.bytes,
      namespace: loaded.namespace,
      keyOrPath: loaded.keyOrPath,
      etagOrMtime: loaded.etagOrMtime,
      targetWidth: options.width,
      targetHeight: options.height,
      format: options.format,
      quality: options.quality,
      fit: options.fit,
    });
    return { variant, sourceBytes: loaded.bytes };
  }

  private async resolveVariantsWithBytes(options: {
    src?: string;
    key?: string;
    storage?: string;
    widths?: number[];
    format?: ImageFormat;
    quality?: number;
    fit?: "fill" | "inside";
    templatePath: string;
  }): Promise<{ variants: ProcessedVariant[]; sourceBytes: Uint8Array }> {
    const loaded = await this.loadSourceBytes(options);
    const variants = await this.imageProcessor.processMultiWidths({
      bytes: loaded.bytes,
      namespace: loaded.namespace,
      keyOrPath: loaded.keyOrPath,
      etagOrMtime: loaded.etagOrMtime,
      widths: options.widths,
      format: options.format,
      quality: options.quality,
      fit: options.fit,
    });
    return { variants, sourceBytes: loaded.bytes };
  }

  private buildImgTag(
    variants: ProcessedVariant[],
    attrs: Record<string, string>,
    widths?: number[],
    placeholderUrl?: string
  ): string {
    const fallbackVariant = variants[variants.length - 1];
    const fallbackUrl = `/assets/images/${fallbackVariant.hash}.${fallbackVariant.format}`;
    const fallbackSrc = this.emittedAssets.get(fallbackUrl)?.url || fallbackUrl;

    let widthVal = attrs.width;
    let heightVal = attrs.height;
    if (widthVal && !heightVal) {
      const wNum = parseInt(widthVal, 10);
      if (!isNaN(wNum) && wNum > 0 && fallbackVariant.width > 0) {
        heightVal = String(Math.max(1, Math.round((fallbackVariant.height / fallbackVariant.width) * wNum)));
      }
    } else if (!widthVal && heightVal) {
      const hNum = parseInt(heightVal, 10);
      if (!isNaN(hNum) && hNum > 0 && fallbackVariant.height > 0) {
        widthVal = String(Math.max(1, Math.round((fallbackVariant.width / fallbackVariant.height) * hNum)));
      }
    }
    widthVal = widthVal || String(fallbackVariant.width);
    heightVal = heightVal || String(fallbackVariant.height);

    const loading = attrs.loading ?? "lazy";
    const decoding = attrs.decoding ?? "async";
    const alt = attrs.alt ?? "";

    let srcsetAttr = "";
    let sizesResult = "";
    if (variants.length > 1 || (widths && widths.length > 0)) {
      const srcsetEntries = variants.map(
        (v) => `/assets/images/${v.hash}.${v.format} ${v.width}w`
      );
      srcsetAttr = ` srcset="${srcsetEntries.join(", ")}"`;
      sizesResult = ` sizes="${attrs.sizes || "100vw"}"`;
    }

    const extraAttrsList: string[] = [];
    for (const [k, v] of Object.entries(attrs)) {
      if (!RESERVED_PHOTO_ATTRS.has(k)) {
        if (k === "style" && placeholderUrl) {
          extraAttrsList.push(
            `style="${escapeHtml(v)};background-size:cover;background-image:url(${placeholderUrl})"`
          );
          continue;
        }
        extraAttrsList.push(v === "" ? k : `${k}="${escapeHtml(v)}"`);
      }
    }
    if (placeholderUrl && !("style" in attrs)) {
      extraAttrsList.push(
        `style="background-size:cover;background-image:url(${placeholderUrl})"`
      );
    }
    if (placeholderUrl) {
      extraAttrsList.push(`data-placeholder="${placeholderUrl}"`);
    }
    const extraAttrs = extraAttrsList.length > 0 ? " " + extraAttrsList.join(" ") : "";

    return `<img src="${fallbackSrc}"${srcsetAttr}${sizesResult} width="${widthVal}" height="${heightVal}" loading="${loading}" decoding="${decoding}" alt="${escapeHtml(alt)}"${extraAttrs}>`;
  }
}
