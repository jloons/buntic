export interface StorageAssetResult {
  bytes: Uint8Array;
  etag?: string;
  contentType?: string;
}

export type StorageLoaderFn = (
  key: string
) => Promise<StorageAssetResult | Uint8Array | Response | ArrayBuffer> | StorageAssetResult | Uint8Array | Response | ArrayBuffer;

export interface SeoImageConfig {
  src?: string;
  key?: string;
  storage?: string;
  alt?: string;
  /** Set to false to reference pre-built images as-is without re-encoding to 1200x630 WebP */
  optimize?: boolean;
}

export interface RouteSitemapConfig {
  exclude?: boolean;
  priority?: number | string;
  changefreq?: "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  lastmod?: string | Date;
}

export interface PageSeo {
  title?: string;
  description?: string;
  image?: string | SeoImageConfig;
  url?: string;
  type?: string;
  twitterCard?: "summary" | "summary_large_image";
  siteName?: string;
  locale?: string;
  noindex?: boolean;
  nofollow?: boolean;
  robots?: string;
  publishedTime?: string | Date;
  modifiedTime?: string | Date;
  author?: string;
  tags?: string[];
  sitemap?: boolean | RouteSitemapConfig;
}

export interface FeedItem {
  title: string;
  description?: string;
  date?: string | Date;
  author?: string;
  url?: string;
  categories?: string[];
  content?: string;
  image?: string;
}

export interface SiteConfig {
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  locale?: string;
  twitterHandle?: string;
  defaultOgImage?: string | SeoImageConfig;
  defaultStorage?: string;
}

export interface SeoConfig {
  sitemap?: boolean;
  robots?: boolean | { allow?: string[]; disallow?: string[] };
}

export interface FeedsConfig {
  rss?: boolean | string; // true -> "rss.xml" or custom filename
  atom?: boolean | string; // true -> "atom.xml" or custom filename
  title?: string;
  description?: string;
  limit?: number;
}

export interface PhotoAttributes {
  src?: string;
  key?: string;
  storage?: string;
  alt?: string;
  width?: number | string;
  height?: number | string;
  widths?: number[] | string;
  sizes?: string;
  loading?: "lazy" | "eager";
  decoding?: "async" | "sync" | "auto";
  class?: string;
  style?: string;
  id?: string;
  [key: string]: any;
}

export interface BuildConfig {
  /** Output format for HTML pages: "directory" (default: dist/about/index.html) or "file" (dist/about.html) */
  format?: "directory" | "file";
  /** Trailing slash policy for generated urlPath, canonical URLs, sitemap and pagination */
  trailingSlash?: "always" | "never" | "ignore";
}

export interface BunticConfig {
  root?: string;
  pagesDir?: string;
  layoutsDir?: string;
  componentsDir?: string;
  dataDir?: string;
  publicDir?: string;
  storageDir?: string;
  cacheDir?: string;
  outDir?: string;
  port?: number;
  minify?: boolean;
  cssStrategy?: "inline" | "external";
  base?: string;
  build?: BuildConfig;
  site?: SiteConfig;
  seo?: SeoConfig;
  feeds?: FeedsConfig;
  defaultStorage?: string;
}

export interface ResolvedConfig {
  root: string;
  pagesDir: string;
  layoutsDir: string;
  componentsDir: string;
  dataDir: string;
  publicDir: string;
  storageDir: string;
  cacheDir: string;
  outDir: string;
  port: number;
  minify: boolean;
  cssStrategy: "inline" | "external";
  base?: string;
  build?: BuildConfig;
  site?: SiteConfig;
  seo?: SeoConfig;
  feeds?: FeedsConfig;
  defaultStorage?: string;
}

export interface PageInfo {
  relativeFilePath: string; // e.g. "index.html" or "blog/post.html"
  absoluteFilePath: string;
  urlPath: string;          // e.g. "/" or "/blog/post"
  outputFilePath: string;   // e.g. "dist/index.html" or "dist/blog/post.html"
}

export interface StaticPathResult<
  TParams extends Record<string, string | number> = Record<string, string | number>,
  TProps extends Record<string, any> = Record<string, any>,
> {
  params: TParams;
  props?: TProps;
  seo?: PageSeo;
  feed?: FeedItem;
}

export interface StaticProps<TProps extends Record<string, any> = Record<string, any>> {
  props: TProps;
  seo?: PageSeo;
  feed?: FeedItem;
}

export type DynamicPaths<
  TParams extends Record<string, string | number> = Record<string, string>,
  TProps extends Record<string, any> = Record<string, any>,
> = Array<StaticPathResult<TParams, TProps>>;

export interface PublicConfigSummary {
  site?: SiteConfig;
  base?: string;
  build?: BuildConfig;
  seo?: SeoConfig;
  feeds?: FeedsConfig;
}

export interface GlobalDataLoaderContext {
  env: Record<string, string>;
  site?: SiteConfig;
  config: PublicConfigSummary;
}

export interface StaticLoaderContext {
  data: Record<string, any>;
  env: Record<string, string>;
  site?: SiteConfig & Record<string, any>;
  config: PublicConfigSummary;
  getImage: (options: import("./assets/photo-tag.ts").GetImageOptions) => Promise<
    import("./assets/photo-tag.ts").GetImageResult
  >;
}

export interface DynamicLoaderContext extends StaticLoaderContext {
  paginate: <T = any>(items: T[], options?: PaginateOptions) => StaticPathResult[];
}

export interface EndpointContext<
  TParams extends Record<string, string> = Record<string, string>,
  TProps extends Record<string, any> = Record<string, any>,
> extends StaticLoaderContext {
  params: TParams;
  props: TProps;
}

export interface PaginateOptions {
  pageSize?: number;
  props?: Record<string, any>;
  seo?: PageSeo;
  feed?: FeedItem;
}

export interface PaginatePage<T = any> {
  data: T[];
  start: number;
  end: number;
  total: number;
  currentPage: number;
  size: number;
  lastPage: number;
  url: {
    current: string;
    prev: string | null;
    next: string | null;
  };
}

export interface PageRouteInfo {
  /** Relative path pattern, e.g. "blog/[slug].html" or "about.html" */
  patternRelativePath: string;
  /** Absolute file path of the HTML template */
  templateFilePath: string;
  /** Clean URL path, e.g. "/blog/mi-post" or "/" */
  urlPath: string;
  /** Output file path in outDir (Clean URL: dist/.../index.html) */
  outputFilePath: string;
  /** Route parameters, e.g. { slug: "mi-post" } */
  params: Record<string, string>;
  /** Properties passed to the template */
  props: Record<string, any>;
  /** Whether this is a dynamic route */
  isDynamic: boolean;
  /** SEO metadata for this route */
  seo?: PageSeo;
  /** Feed item metadata for this route */
  feed?: FeedItem;
  /** Whether this route is a non-HTML endpoint (e.g. pages/search.json.ts) */
  isEndpoint?: boolean;
  /** Content-Type for non-HTML endpoint responses */
  endpointContentType?: string;
  /** Rendered body for non-HTML endpoint routes */
  endpointBody?: string | Uint8Array;
}
