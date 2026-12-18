import type { BunticConfig } from "./types.ts";
import type { BuildOptions, BuildResult } from "./builder/builder.ts";
import type { DevServerInstance } from "./server/dev.ts";

export type {
  BuildConfig,
  BunticConfig,
  ResolvedConfig,
  PageInfo,
  PageRouteInfo,
  StaticPathResult,
  StaticProps,
  DynamicPaths,
  PublicConfigSummary,
  GlobalDataLoaderContext,
  StaticLoaderContext,
  DynamicLoaderContext,
  EndpointContext,
  PaginateOptions,
  PaginatePage,
  SiteConfig,
  SeoConfig,
  SeoImageConfig,
  RouteSitemapConfig,
  FeedsConfig,
  PageSeo,
  FeedItem,
  PhotoAttributes,
  StorageAssetResult,
  StorageLoaderFn,
} from "./types.ts";

export { defineConfig, resolveConfig, findProjectRoot } from "./config.ts";
export { TemplateEngine } from "./template/engine.ts";
export {
  BunticTemplateError,
  type TemplateErrorLocation,
  type TemplateErrorOptions,
} from "./template/errors.ts";
export { loadPublicEnv, isReservedNamespace, parseEnvContent } from "./env.ts";
export {
  resolveAllRoutes,
  createPaginator,
  buildCleanUrl,
  validateRouteParams,
  extractRouteTokens,
  isDynamicPattern,
  findCoLocatedLoader,
} from "./router/routes.ts";

export { AssetCache } from "./assets/cache.ts";
export { ImageProcessor, type ImageFormat, type ProcessedVariant } from "./assets/image-processor.ts";
export {
  PhotoProcessor,
  type EmittedAsset,
  type GetImageOptions,
  type GetImageVariant,
  type GetImageResult,
} from "./assets/photo-tag.ts";
export { getImage } from "./assets/get-image.ts";
export { StorageManager } from "./storage/loader.ts";
export {
  OrasClient,
  createOrasStorage,
  parseOciReference,
  formatOciReference,
  AuthManager,
  loadStoredCredentials,
  parseWwwAuthenticate,
  type OrasClientOptions,
  type OrasStorageOptions,
  type OCIReference,
  type OCIManifest,
  type OCIDescriptor,
  type PushOptions,
  type PushResult,
  type PullOptions,
  type PullResult,
  type BlobStreamResult,
  type AuthCredentials,
  type BasicAuth,
  type TokenAuth,
} from "./storage/oras/index.ts";
export { SeoMetadataEngine } from "./seo/metadata.ts";
export { generateSitemapXml } from "./seo/sitemap.ts";
export { generateRobotsTxt } from "./seo/robots.ts";
export { generateRss2Xml, generateAtomXml, extractFeedEntries } from "./seo/feeds.ts";

export {
  Builder,
  detectPublicCollisions,
  assertNoPublicCollisions,
  type BuildResult,
  type BuildOptions,
  type PublicCollision,
} from "./builder/builder.ts";
export { startDevServer, type DevServerInstance } from "./server/dev.ts";
export {
  initProject,
  updateProject,
  AVAILABLE_TEMPLATES,
  type TemplateName,
  type InitProjectOptions,
  type InitProjectResult,
  type UpdateProjectOptions,
  type UpdateProjectResult,
} from "./init.ts";
export {
  registerBunticModuleResolver,
  syncProjectTypes,
} from "./runtime.ts";
export {
  parseFrontmatter,
  parseMarkdown,
  slugifyHeading,
  type MarkdownHeading,
  type MarkdownOptions,
  type MarkdownResult,
} from "./content/markdown.ts";
export {
  s,
  defineCollection,
  getCollection,
  getEntry,
  type SchemaType,
  type CollectionValidator,
  type CollectionDefinition,
  type CollectionEntry,
  type GetCollectionOptions,
} from "./content/collections.ts";
export { runCLI } from "./cli.ts";

/**
 * Programmatic helper to build a site.
 */
export async function build(
  dir = ".",
  overrides: Partial<BunticConfig> = {},
  options: BuildOptions = {}
): Promise<BuildResult> {
  const { resolveConfig } = await import("./config.ts");
  const { Builder } = await import("./builder/builder.ts");
  const config = await resolveConfig(dir, overrides);
  const builder = new Builder(config);
  return builder.build(options);
}

/**
 * Programmatic helper to start dev server.
 */
export async function dev(
  dir = ".",
  overrides: Partial<BunticConfig> = {}
): Promise<DevServerInstance> {
  const { resolveConfig } = await import("./config.ts");
  const { startDevServer } = await import("./server/dev.ts");
  const config = await resolveConfig(dir, overrides);
  return startDevServer(config);
}
