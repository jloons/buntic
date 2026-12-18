import type { ResolvedConfig } from "../types.ts";
import { AssetCache } from "./cache.ts";

export type ImageFormat = "webp" | "jpeg" | "png" | "avif";

export interface ProcessedVariant {
  bytes: Uint8Array;
  width: number;
  height: number;
  hash: string;
  format: ImageFormat;
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  const workers = Array.from({ length: limit }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  });

  await Promise.all(workers);
  return results;
}

export class ImageProcessor {
  public cache: AssetCache;
  private ramCache: Map<string, ProcessedVariant> = new Map();

  constructor(config: ResolvedConfig) {
    this.cache = new AssetCache(config.cacheDir);
  }

  public async getMetadata(bytes: Uint8Array): Promise<{ width: number; height: number; format: string }> {
    const img = new Bun.Image(bytes);
    const meta = await img.metadata();
    return {
      width: meta.width,
      height: meta.height,
      format: meta.format || "unknown",
    };
  }

  public async generatePlaceholder(bytes: Uint8Array): Promise<string> {
    const img = new Bun.Image(bytes);
    return img.placeholder("dataurl");
  }

  private computeContentFingerprint(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 16);
  }

  private async encodeImage(
    img: InstanceType<typeof Bun.Image>,
    format: ImageFormat,
    quality?: number
  ): Promise<Uint8Array> {
    switch (format) {
      case "jpeg":
        return (await img.jpeg(quality !== undefined ? { quality } : undefined)).bytes();
      case "png":
        return (await img.png()).bytes();
      case "avif":
        try {
          return (await img.avif(quality !== undefined ? { quality } : undefined)).bytes();
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code;
          if (code === "ERR_IMAGE_FORMAT_UNSUPPORTED") {
            throw new Error(
              `[Buntic Image Error] AVIF encoding is not supported on this OS/runtime. Use "webp", "jpeg", or "png" instead.`
            );
          }
          throw err;
        }
      case "webp":
      default:
        return (await img.webp(quality !== undefined ? { quality } : undefined)).bytes();
    }
  }

  public async processImage(options: {
    bytes: Uint8Array;
    namespace: string;
    keyOrPath: string;
    etagOrMtime?: string | number;
    targetWidth?: number;
    targetHeight?: number;
    format?: ImageFormat;
    quality?: number;
    fit?: "fill" | "inside";
    withoutEnlargement?: boolean;
  }): Promise<ProcessedVariant> {
    const {
      bytes,
      namespace,
      keyOrPath,
      etagOrMtime,
      targetWidth,
      targetHeight,
      format = "webp",
      quality,
      fit = "inside",
      withoutEnlargement = true,
    } = options;
    const contentId = this.computeContentFingerprint(bytes);

    return this.getOrComputeVariant({
      namespace,
      format,
      hashParts: [
        namespace,
        contentId,
        targetWidth ? `${targetWidth}w` : "origw",
        targetHeight ? `${targetHeight}h` : "origh",
        quality ?? "qdef",
        fit,
        format,
        etagOrMtime ?? bytes.length,
        keyOrPath ? "" : "",
      ],
      compute: async () => {
        const originalMeta = await this.getMetadata(bytes);
        let img = new Bun.Image(bytes);
        let finalWidth = originalMeta.width;
        let finalHeight = originalMeta.height;

        if (targetWidth && targetWidth > 0 && (!withoutEnlargement || targetWidth < originalMeta.width)) {
          finalWidth = targetWidth;
          finalHeight =
            targetHeight && targetHeight > 0
              ? targetHeight
              : Math.max(1, Math.round((originalMeta.height / originalMeta.width) * targetWidth));
          img = await img.resize(finalWidth, finalHeight, { fit, withoutEnlargement });
        } else if (
          targetHeight &&
          targetHeight > 0 &&
          (!withoutEnlargement || targetHeight < originalMeta.height)
        ) {
          finalHeight = targetHeight;
          finalWidth = Math.max(1, Math.round((originalMeta.width / originalMeta.height) * targetHeight));
          img = await img.resize(finalWidth, finalHeight, { fit, withoutEnlargement });
        }

        const finalBytes = await this.encodeImage(img, format, quality);

        return {
          bytes: finalBytes,
          width: finalWidth,
          height: finalHeight,
        };
      },
    });
  }

  public async processMultiWidths(options: {
    bytes: Uint8Array;
    namespace: string;
    keyOrPath: string;
    etagOrMtime?: string | number;
    widths?: number[];
    format?: ImageFormat;
    quality?: number;
    fit?: "fill" | "inside";
    concurrency?: number;
  }): Promise<ProcessedVariant[]> {
    const {
      bytes,
      namespace,
      keyOrPath,
      etagOrMtime,
      widths,
      format = "webp",
      quality,
      fit,
      concurrency = 4,
    } = options;

    if (!widths || widths.length === 0) {
      const orig = await this.processImage({
        bytes,
        namespace,
        keyOrPath,
        etagOrMtime,
        format,
        quality,
        fit,
      });
      return [orig];
    }

    const meta = await this.getMetadata(bytes);
    const sortedWidths = Array.from(new Set(widths))
      .filter((w) => w > 0 && w <= meta.width)
      .sort((a, b) => a - b);

    if (sortedWidths.length === 0) {
      const orig = await this.processImage({
        bytes,
        namespace,
        keyOrPath,
        etagOrMtime,
        format,
        quality,
        fit,
      });
      return [orig];
    }

    return mapWithConcurrency(sortedWidths, concurrency, (w) =>
      this.processImage({
        bytes,
        namespace,
        keyOrPath,
        etagOrMtime,
        targetWidth: w,
        format,
        quality,
        fit,
      })
    );
  }

  public async processSocialImage(options: {
    bytes: Uint8Array;
    namespace: string;
    keyOrPath: string;
    etagOrMtime?: string | number;
  }): Promise<ProcessedVariant> {
    const { bytes, namespace, keyOrPath, etagOrMtime } = options;

    return this.getOrComputeVariant({
      namespace,
      format: "webp",
      hashParts: [
        namespace,
        keyOrPath,
        etagOrMtime ?? bytes.length,
        "social-1200x630",
        "webp",
      ],
      compute: async () => {
        const img = new Bun.Image(bytes);
        const resized = await img.resize(1200, 630);
        const webpImg = await resized.webp();
        const finalBytes = await webpImg.bytes();

        return {
          bytes: finalBytes,
          width: 1200,
          height: 630,
        };
      },
    });
  }

  private async getOrComputeVariant(options: {
    namespace: string;
    format: ImageFormat;
    hashParts: (string | number | undefined | null)[];
    compute: () => Promise<{ bytes: Uint8Array; width: number; height: number }>;
  }): Promise<ProcessedVariant> {
    const { namespace, format, hashParts, compute } = options;
    const hash = this.cache.computeHash(hashParts);
    const ramKey = `${namespace}:${hash}:${format}`;

    const fromRam = this.ramCache.get(ramKey);
    if (fromRam) {
      return fromRam;
    }

    const cachedBytes = await this.cache.get(namespace, hash, format);
    if (cachedBytes) {
      try {
        const meta = await this.getMetadata(cachedBytes);
        const result: ProcessedVariant = {
          bytes: cachedBytes,
          width: meta.width,
          height: meta.height,
          hash,
          format,
        };
        this.ramCache.set(ramKey, result);
        return result;
      } catch {
        // Re-process if cached file is corrupted
      }
    }

    const computed = await compute();
    await this.cache.set(namespace, hash, computed.bytes, format);

    const result: ProcessedVariant = {
      bytes: computed.bytes,
      width: computed.width,
      height: computed.height,
      hash,
      format,
    };

    this.ramCache.set(ramKey, result);
    return result;
  }
}
