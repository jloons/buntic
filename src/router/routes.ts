import { join, relative, sep } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type {
  FeedItem,
  PageRouteInfo,
  PageSeo,
  PaginateOptions,
  PaginatePage,
  ResolvedConfig,
  StaticPathResult,
} from "../types.ts";
import { getImage } from "../assets/get-image.ts";
import { parseMarkdown } from "../content/markdown.ts";
import { getMimeType } from "../server/dev-helpers.ts";
import { logError, logWarn } from "../utils/logger.ts";
import { walkFiles } from "../utils/paths.ts";

export interface StaticLoaderResult {
  props: Record<string, unknown>;
  seo?: PageSeo;
  feed?: FeedItem;
}

/**
 * Extracts parameter tokens from a route path, e.g. "blog/[slug].html" -> ["slug"],
 * "docs/[...slug].html" -> ["slug"].
 */
export function extractRouteTokens(routePattern: string): string[] {
  const matches = routePattern.match(/\[(?:\.\.\.)?([a-zA-Z0-9_-]+)\]/g);
  if (!matches) return [];
  return matches.map((m) => m.slice(1, -1).replace(/^\.\.\./, ""));
}

/**
 * Checks whether a relative path contains dynamic parameter brackets.
 */
export function isDynamicPattern(routePattern: string): boolean {
  return /\[(?:\.\.\.)?[a-zA-Z0-9_-]+\]/.test(routePattern);
}

export function isCatchAllToken(routePattern: string, token: string): boolean {
  return routePattern.includes(`[...${token}]`);
}

export function isEndpointFile(filePathOrName: string): boolean {
  const normalized = filePathOrName.replace(/\\/g, "/");
  if (/\.data\.(ts|js|mjs)$/i.test(normalized) || normalized.endsWith(".d.ts")) {
    return false;
  }
  return /\.[a-z0-9]+\.(ts|js|mjs)$/i.test(normalized);
}

/**
 * Finds a co-located data loader (.data.ts, .data.js, .data.mjs) for a given template file.
 */
export function findCoLocatedLoader(templateFilePath: string): string | null {
  const basePath = templateFilePath.replace(/\.(html|md)$/, "");
  const candidates = [
    `${basePath}.data.ts`,
    `${basePath}.data.js`,
    `${basePath}.data.mjs`,
  ];

  for (const cand of candidates) {
    if (existsSync(cand)) {
      return cand;
    }
  }

  return null;
}

/**
 * Executes a co-located static page data loader (`.data.ts` / `.data.js`) and normalizes
 * `{ props, seo, feed }` or plain object returns.
 */
export async function executeStaticLoader(
  loaderPath: string,
  globalData: Record<string, unknown>,
  options?: { cacheBust?: boolean }
): Promise<StaticLoaderResult> {
  const importPath = options?.cacheBust ? `${loaderPath}?t=${Date.now()}` : loaderPath;
  const mod = await import(importPath);
  const handler = mod.default ?? mod.getStaticPaths ?? mod.loader;

  if (typeof handler !== "function") {
    return { props: {} };
  }

  const result = await handler({
    data: globalData,
    env: (globalData.env as Record<string, string>) || {},
    site: globalData.site,
    config: globalData.config,
    getImage,
  });

  if (result && typeof result === "object" && !Array.isArray(result)) {
    const record = result as Record<string, unknown>;
    if ("props" in record || "seo" in record || "feed" in record) {
      return {
        props: (record.props as Record<string, unknown>) || {},
        seo: record.seo as PageSeo | undefined,
        feed: record.feed as FeedItem | undefined,
      };
    }
    return { props: record };
  }

  return { props: {} };
}

export interface CleanUrlOptions {
  format?: "directory" | "file";
  trailingSlash?: "always" | "never" | "ignore";
  base?: string;
}

function normalizeBase(rawBase?: string): string {
  if (!rawBase || rawBase.trim() === "" || rawBase.trim() === "/") return "/";
  const trimmed = rawBase.trim().replace(/^\/+|\/+$/g, "");
  return trimmed ? `/${trimmed}` : "/";
}

function formatRouteUrl(
  slug: string,
  options?: { trailingSlash?: "always" | "never" | "ignore"; base?: string }
): string {
  const base = normalizeBase(options?.base);
  const trailingSlash = options?.trailingSlash ?? "ignore";
  const cleanSlug = slug.replace(/^\/+|\/+$/g, "");

  if (!cleanSlug) {
    if (base === "/") return "/";
    return trailingSlash === "always" ? `${base}/` : base;
  }

  const withBase = base === "/" ? `/${cleanSlug}` : `${base}/${cleanSlug}`;
  return trailingSlash === "always" ? `${withBase}/` : withBase;
}

/**
 * Creates a declarative pagination helper for a given base route URL.
 * Automatically handles page 1 omission for canonical clean URLs.
 */
export function createPaginator(
  baseRouteUrl: string,
  options?: { trailingSlash?: "always" | "never" | "ignore"; base?: string }
) {
  const normalizedBase = baseRouteUrl === "/" ? "" : baseRouteUrl.replace(/^\/+|\/+$/g, "");

  return function paginate<T = unknown>(
    items: T[],
    paginateOpts?: PaginateOptions
  ): StaticPathResult[] {
    const pageSize = Math.max(1, paginateOpts?.pageSize || 10);
    const total = items.length;
    const lastPage = Math.max(1, Math.ceil(total / pageSize));
    const results: StaticPathResult[] = [];

    for (let p = 1; p <= lastPage; p++) {
      const start = (p - 1) * pageSize;
      const end = start + pageSize;
      const pageData = items.slice(start, end);

      const currentSlug = p === 1 ? normalizedBase : (normalizedBase ? `${normalizedBase}/${p}` : `${p}`);
      const prevSlug =
        p === 1
          ? null
          : p === 2
            ? normalizedBase
            : normalizedBase
              ? `${normalizedBase}/${p - 1}`
              : `${p - 1}`;
      const nextSlug =
        p < lastPage ? (normalizedBase ? `${normalizedBase}/${p + 1}` : `${p + 1}`) : null;

      const currentUrl = formatRouteUrl(currentSlug, options);
      const prevUrl = prevSlug !== null ? formatRouteUrl(prevSlug, options) : null;
      const nextUrl = nextSlug !== null ? formatRouteUrl(nextSlug, options) : null;

      const pageInfo: PaginatePage<T> = {
        data: pageData,
        start,
        end: Math.min(end, total),
        total,
        currentPage: p,
        size: pageSize,
        lastPage,
        url: {
          current: currentUrl,
          prev: prevUrl,
          next: nextUrl,
        },
      };

      results.push({
        params: { page: String(p) },
        props: {
          ...(paginateOpts?.props || {}),
          page: pageInfo,
        },
      });
    }

    return results;
  };
}

/**
 * Validates route parameters: ensures they exist, are non-empty, and URL-safe.
 */
export function validateRouteParams(
  requiredTokens: string[],
  params: Record<string, unknown>,
  loaderPath: string,
  patternRelPath = ""
): Record<string, string> {
  const cleanParams: Record<string, string> = {};

  for (const token of requiredTokens) {
    const rawVal = params[token];

    if (rawVal === undefined || rawVal === null) {
      throw new Error(
        `[Buntic Error]: Missing required route parameter "${token}" in loader "${loaderPath}".\n` +
          `  Provided parameters: ${JSON.stringify(params)}`
      );
    }

    let strVal = String(rawVal).trim();
    const isCatchAll = patternRelPath ? isCatchAllToken(patternRelPath, token) : false;
    if (isCatchAll) {
      strVal = strVal.replace(/^\/+|\/+$/g, "");
    }

    if (strVal === "") {
      throw new Error(
        `[Buntic Error]: Route parameter "${token}" in loader "${loaderPath}" cannot be an empty string.`
      );
    }

    if (isCatchAll) {
      if (/[\\?#\0]/.test(strVal) || strVal.split("/").some((seg) => seg === "..")) {
        throw new Error(
          `[Buntic Error]: Catch-all route parameter "${token}" with value "${strVal}" in "${loaderPath}" contains invalid characters or path traversal.`
        );
      }
    } else if (/[\/\\?#\0]/.test(strVal)) {
      throw new Error(
        `[Buntic Error]: Route parameter "${token}" with value "${strVal}" in "${loaderPath}" contains invalid characters (/ \\ ? #).`
      );
    }

    cleanParams[token] = strVal;
  }

  return cleanParams;
}

/**
 * Builds a clean URL path and relative output file path from a template pattern and parameters.
 */
export function buildCleanUrl(
  patternRelPath: string,
  params: Record<string, string>,
  options?: CleanUrlOptions
): { urlPath: string; relOutputPath: string } {
  const isDynamic = isDynamicPattern(patternRelPath);
  const format = options?.format ?? "directory";

  let pathStr = patternRelPath.split(sep).join("/");
  pathStr = pathStr.replace(/\.(html|md)$/, "");

  const isPageParam = pathStr.endsWith("/[page]") || pathStr === "[page]";
  const isFirstPage = String(params.page) === "1";

  if (isPageParam && isFirstPage) {
    if (pathStr === "[page]") {
      pathStr = "";
    } else {
      pathStr = pathStr.replace(/\/\[page\]$/, "");
    }
  } else {
    for (const [key, val] of Object.entries(params)) {
      pathStr = pathStr.replaceAll(`[...${key}]`, val);
      pathStr = pathStr.replaceAll(`[${key}]`, val);
    }
  }

  let cleanSlug = pathStr.replace(/^\/+|\/+$/g, "");
  if (cleanSlug === "index") {
    cleanSlug = "";
  } else if (cleanSlug.endsWith("/index")) {
    cleanSlug = cleanSlug.slice(0, -6).replace(/^\/+|\/+$/g, "");
  }

  if (cleanSlug === "") {
    return {
      urlPath: formatRouteUrl("", options),
      relOutputPath: "index.html",
    };
  }

  if (cleanSlug === "404") {
    return {
      urlPath: formatRouteUrl("404", options),
      relOutputPath: "404.html",
    };
  }

  const cleanUrl = formatRouteUrl(cleanSlug, options);

  let relOutputPath: string;
  if (format === "file" && !isDynamic && !isPageParam && !patternRelPath.endsWith("index.html")) {
    relOutputPath = `${cleanSlug}.html`;
  } else {
    relOutputPath = `${cleanSlug}/index.html`;
  }

  return {
    urlPath: cleanUrl,
    relOutputPath,
  };
}

function registerRouteOrThrow(
  urlRegistry: Map<string, string>,
  urlPath: string,
  sourceDesc: string
): void {
  if (urlRegistry.has(urlPath)) {
    throw new Error(
      `[Buntic Collision Error]: Duplicate route generated for "${urlPath}".\n` +
        `  - First generated by: ${urlRegistry.get(urlPath)}\n` +
        `  - Conflicting with:   ${sourceDesc}`
    );
  }
  urlRegistry.set(urlPath, sourceDesc);
}

async function resolveStaticRoute(options: {
  config: ResolvedConfig;
  templatePath: string;
  relPattern: string;
  loaderPath: string | null;
  globalData: Record<string, unknown>;
  cacheBust?: boolean;
  includeDrafts?: boolean;
  urlRegistry: Map<string, string>;
}): Promise<PageRouteInfo | null> {
  const {
    config,
    templatePath,
    relPattern,
    loaderPath,
    globalData,
    cacheBust,
    includeDrafts,
    urlRegistry,
  } = options;

  let mdProps: Record<string, unknown> = {};
  let mdSeo: PageSeo | undefined;
  let mdFeed: FeedItem | undefined;

  if (templatePath.endsWith(".md")) {
    const rawMd = readFileSync(templatePath, "utf8");
    const parsed = parseMarkdown(rawMd, { filePath: templatePath });
    if (parsed.data.draft === true && !includeDrafts) {
      return null;
    }
    mdProps = {
      ...parsed.data,
      content: parsed.html,
      html: parsed.html,
      headings: parsed.headings,
      excerpt: parsed.excerpt,
      wordCount: parsed.wordCount,
      readingTime: parsed.readingTime,
    };
    if (
      parsed.data.title ||
      parsed.data.description ||
      parsed.data.image ||
      parsed.data.noindex !== undefined
    ) {
      mdSeo = {
        title: typeof parsed.data.title === "string" ? parsed.data.title : undefined,
        description:
          typeof parsed.data.description === "string" ? parsed.data.description : undefined,
        image:
          typeof parsed.data.image === "string"
            ? parsed.data.image
            : (parsed.data.image as PageSeo["image"]),
        noindex: parsed.data.noindex === true,
        publishedTime:
          parsed.data.date instanceof Date || typeof parsed.data.date === "string"
            ? parsed.data.date
            : undefined,
        author: typeof parsed.data.author === "string" ? parsed.data.author : undefined,
        tags: Array.isArray(parsed.data.tags) ? (parsed.data.tags as string[]) : undefined,
      };
    }
    if (parsed.data.feed === true || (parsed.data.feed !== false && parsed.data.date && parsed.data.title)) {
      mdFeed = {
        title: String(parsed.data.title || relPattern),
        description:
          typeof parsed.data.description === "string" ? parsed.data.description : parsed.excerpt,
        date:
          parsed.data.date instanceof Date || typeof parsed.data.date === "string"
            ? parsed.data.date
            : undefined,
        author: typeof parsed.data.author === "string" ? parsed.data.author : undefined,
        categories: Array.isArray(parsed.data.tags) ? (parsed.data.tags as string[]) : undefined,
      };
    }
  }

  let loaderResult: StaticLoaderResult = { props: {} };
  if (loaderPath) {
    try {
      loaderResult = await executeStaticLoader(loaderPath, globalData, { cacheBust });
    } catch (err: unknown) {
      logError(`Error executing loader "${relative(config.root, loaderPath)}"`, err);
      throw err;
    }
  }

  const { urlPath, relOutputPath } = buildCleanUrl(relPattern, {}, {
    format: config.build?.format,
    trailingSlash: config.build?.trailingSlash,
    base: config.base,
  });
  registerRouteOrThrow(urlRegistry, urlPath, relPattern);

  return {
    patternRelativePath: relPattern,
    templateFilePath: templatePath,
    urlPath,
    outputFilePath: join(config.outDir, relOutputPath),
    params: {},
    props: { ...mdProps, ...loaderResult.props },
    isDynamic: false,
    seo: loaderResult.seo ?? mdSeo,
    feed: loaderResult.feed ?? mdFeed,
  };
}

async function resolveDynamicRoutes(options: {
  config: ResolvedConfig;
  templatePath: string;
  relPattern: string;
  tokens: string[];
  loaderPath: string | null;
  globalData: Record<string, unknown>;
  cacheBust?: boolean;
  urlRegistry: Map<string, string>;
}): Promise<PageRouteInfo[]> {
  const {
    config,
    templatePath,
    relPattern,
    tokens,
    loaderPath,
    globalData,
    cacheBust,
    urlRegistry,
  } = options;

  if (!loaderPath) {
    const expected = relPattern.replace(/\.html$/, ".data.ts");
    throw new Error(
      `[Buntic Error]: Dynamic page "${relPattern}" contains parameter(s) [${tokens.join(", ")}], but no co-located loader was found.\n` +
        `👉 Create "${expected}" exporting a default async function or getStaticPaths().`
    );
  }

  const relLoader = relative(config.root, loaderPath);
  let mod: Record<string, unknown>;
  try {
    const importPath = cacheBust ? `${loaderPath}?t=${Date.now()}` : loaderPath;
    mod = (await import(importPath)) as Record<string, unknown>;
  } catch (err: unknown) {
    logError(`Failed to import loader "${relLoader}"`, err);
    throw err;
  }

  const handler = mod.default ?? mod.getStaticPaths;
  if (typeof handler !== "function") {
    throw new Error(
      `[Buntic Error]: Loader "${relLoader}" must export a default function ("export default async function") or "getStaticPaths".`
    );
  }

  const basePattern = relPattern.split(sep).join("/").replace(/\.html$/, "");
  const lastSlash = basePattern.lastIndexOf("/");
  const baseRouteUrl = lastSlash === -1 ? "/" : "/" + basePattern.slice(0, lastSlash);

  let pathsResult: unknown;
  try {
    pathsResult = await handler({
      data: globalData,
      env: (globalData.env as Record<string, string>) || {},
      site: globalData.site,
      config: globalData.config,
      getImage,
      paginate: createPaginator(baseRouteUrl, {
        trailingSlash: config.build?.trailingSlash,
        base: config.base,
      }),
    });
  } catch (err: unknown) {
    logError(`Error executing dynamic loader "${relLoader}"`, err);
    throw err;
  }

  if (!Array.isArray(pathsResult)) {
    throw new Error(
      `[Buntic Error]: Dynamic loader "${relLoader}" must return an Array of path objects ({ params, props }). Received: ${typeof pathsResult}.`
    );
  }

  if (pathsResult.length === 0) {
    logWarn(`Dynamic loader "${relLoader}" returned 0 paths. No pages generated for "${relPattern}".`);
    return [];
  }

  const resolved: PageRouteInfo[] = [];
  for (let i = 0; i < pathsResult.length; i++) {
    const item = pathsResult[i] as StaticPathResult | undefined;
    if (!item || typeof item !== "object" || !item.params || typeof item.params !== "object") {
      throw new Error(
        `[Buntic Error]: Item at index ${i} in loader "${relLoader}" must be an object with a "params" property.\n` +
          `  Received: ${JSON.stringify(item)}`
      );
    }

    const cleanParams = validateRouteParams(tokens, item.params, relLoader, relPattern);
    const { urlPath, relOutputPath } = buildCleanUrl(relPattern, cleanParams, {
      format: config.build?.format,
      trailingSlash: config.build?.trailingSlash,
      base: config.base,
    });
    const sourceDesc = `${relLoader} (params: ${JSON.stringify(cleanParams)})`;

    registerRouteOrThrow(urlRegistry, urlPath, sourceDesc);

    resolved.push({
      patternRelativePath: relPattern,
      templateFilePath: templatePath,
      urlPath,
      outputFilePath: join(config.outDir, relOutputPath),
      params: cleanParams,
      props: item.props || {},
      isDynamic: true,
      seo: item.seo,
      feed: item.feed,
    });
  }

  return resolved;
}

async function normalizeEndpointResponse(
  rawResult: unknown,
  outputRelPath: string
): Promise<{ body: string | Uint8Array; contentType: string }> {
  const defaultMime = getMimeType(outputRelPath);

  if (rawResult instanceof Response) {
    const contentType = rawResult.headers.get("content-type") || defaultMime;
    const buf = await rawResult.arrayBuffer();
    return { body: new Uint8Array(buf), contentType };
  }
  if (rawResult instanceof Uint8Array) {
    return { body: rawResult, contentType: defaultMime };
  }
  if (rawResult instanceof ArrayBuffer) {
    return { body: new Uint8Array(rawResult), contentType: defaultMime };
  }
  if (typeof rawResult === "string") {
    return { body: rawResult, contentType: defaultMime };
  }
  if (rawResult !== undefined && rawResult !== null && typeof rawResult === "object") {
    return {
      body: JSON.stringify(rawResult),
      contentType: outputRelPath.endsWith(".json")
        ? "application/json; charset=utf-8"
        : defaultMime,
    };
  }
  return { body: "", contentType: defaultMime };
}

async function resolveEndpointRoutes(options: {
  config: ResolvedConfig;
  endpointPath: string;
  relPattern: string;
  globalData: Record<string, unknown>;
  cacheBust?: boolean;
  urlRegistry: Map<string, string>;
}): Promise<PageRouteInfo[]> {
  const { config, endpointPath, relPattern, globalData, cacheBust, urlRegistry } = options;
  const relEndpoint = relative(config.root, endpointPath);
  const importPath = cacheBust ? `${endpointPath}?t=${Date.now()}` : endpointPath;
  const mod = (await import(importPath)) as Record<string, unknown>;

  const handler = (mod.GET ?? mod.default) as ((ctx: any) => unknown) | undefined;
  if (typeof handler !== "function") {
    throw new Error(
      `[Buntic Error]: Endpoint "${relEndpoint}" must export a "GET" or "default" function.`
    );
  }

  const isDynamic = isDynamicPattern(relPattern);
  const tokens = extractRouteTokens(relPattern);
  const targetPattern = relPattern.split(sep).join("/").replace(/\.(ts|js|mjs)$/i, "");

  if (!isDynamic) {
    const urlPath = formatRouteUrl(targetPattern, { base: config.base, trailingSlash: "never" });
    registerRouteOrThrow(urlRegistry, urlPath, relPattern);
    const rawResult = await handler({
      data: globalData,
      env: (globalData.env as Record<string, string>) || {},
      site: globalData.site,
      config: globalData.config,
      getImage,
      params: {},
      props: {},
    });
    const { body, contentType } = await normalizeEndpointResponse(rawResult, targetPattern);
    return [
      {
        patternRelativePath: relPattern,
        templateFilePath: endpointPath,
        urlPath,
        outputFilePath: join(config.outDir, targetPattern),
        params: {},
        props: {},
        isDynamic: false,
        isEndpoint: true,
        endpointBody: body,
        endpointContentType: contentType,
      },
    ];
  }

  const getStaticPaths = mod.getStaticPaths as ((ctx: any) => unknown) | undefined;
  if (typeof getStaticPaths !== "function") {
    throw new Error(
      `[Buntic Error]: Dynamic endpoint "${relEndpoint}" must export "getStaticPaths".`
    );
  }

  const pathsResult = await getStaticPaths({
    data: globalData,
    env: (globalData.env as Record<string, string>) || {},
    site: globalData.site,
    config: globalData.config,
  });

  if (!Array.isArray(pathsResult)) {
    throw new Error(
      `[Buntic Error]: getStaticPaths in "${relEndpoint}" must return an Array.`
    );
  }

  const resolved: PageRouteInfo[] = [];
  for (const item of pathsResult as StaticPathResult[]) {
    const cleanParams = validateRouteParams(tokens, item.params, relEndpoint, relPattern);
    let outRel = targetPattern;
    for (const [k, v] of Object.entries(cleanParams)) {
      outRel = outRel.replaceAll(`[...${k}]`, v).replaceAll(`[${k}]`, v);
    }
    outRel = outRel.replace(/^\/+/, "");
    const urlPath = formatRouteUrl(outRel, { base: config.base, trailingSlash: "never" });
    registerRouteOrThrow(urlRegistry, urlPath, `${relEndpoint} (${JSON.stringify(cleanParams)})`);

    const rawResult = await handler({
      data: globalData,
      env: (globalData.env as Record<string, string>) || {},
      site: globalData.site,
      config: globalData.config,
      getImage,
      params: cleanParams,
      props: item.props || {},
    });
    const { body, contentType } = await normalizeEndpointResponse(rawResult, outRel);
    resolved.push({
      patternRelativePath: relPattern,
      templateFilePath: endpointPath,
      urlPath,
      outputFilePath: join(config.outDir, outRel),
      params: cleanParams,
      props: item.props || {},
      isDynamic: true,
      isEndpoint: true,
      endpointBody: body,
      endpointContentType: contentType,
    });
  }

  return resolved;
}

/**
 * Resolves all routes (static, dynamic, and non-HTML endpoints) in a Buntic project.
 * Enforces co-located loaders, executes them, validates parameters, and prevents URL collisions.
 */
export async function resolveAllRoutes(
  config: ResolvedConfig,
  globalData: Record<string, unknown>,
  options?: { cacheBust?: boolean; includeDrafts?: boolean }
): Promise<PageRouteInfo[]> {
  const pageFiles = walkFiles(config.pagesDir, {
    ignoreDotfiles: true,
    filter: (_abs, entry) =>
      entry.endsWith(".html") || entry.endsWith(".md") || isEndpointFile(entry),
  });
  const routes: PageRouteInfo[] = [];
  const urlRegistry = new Map<string, string>();
  const includeDrafts =
    options?.includeDrafts ?? Boolean((globalThis as Record<string, unknown>).__BUNTIC_DEV_MODE__);

  for (const templatePath of pageFiles) {
    const relPattern = relative(config.pagesDir, templatePath);

    if (isEndpointFile(relPattern)) {
      routes.push(
        ...(await resolveEndpointRoutes({
          config,
          endpointPath: templatePath,
          relPattern,
          globalData,
          cacheBust: options?.cacheBust,
          urlRegistry,
        }))
      );
      continue;
    }

    const isDynamic = isDynamicPattern(relPattern);
    const tokens = extractRouteTokens(relPattern);
    const loaderPath = findCoLocatedLoader(templatePath);

    if (!isDynamic) {
      const staticRoute = await resolveStaticRoute({
        config,
        templatePath,
        relPattern,
        loaderPath,
        globalData,
        cacheBust: options?.cacheBust,
        includeDrafts,
        urlRegistry,
      });
      if (staticRoute) {
        routes.push(staticRoute);
      }
    } else {
      routes.push(
        ...(await resolveDynamicRoutes({
          config,
          templatePath,
          relPattern,
          tokens,
          loaderPath,
          globalData,
          cacheBust: options?.cacheBust,
          urlRegistry,
        }))
      );
    }
  }

  return routes;
}
