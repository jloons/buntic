import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { findProjectRoot } from "../config.ts";
import { walkFiles } from "../utils/paths.ts";
import { parseMarkdown, type MarkdownHeading, type MarkdownOptions } from "./markdown.ts";

export interface SchemaType<T = unknown> {
  parse(value: unknown, path?: string): T;
  optional(): SchemaType<T | undefined>;
}

function createSchema<T>(validator: (value: unknown, path: string) => T): SchemaType<T> {
  return {
    parse(value: unknown, path = "frontmatter"): T {
      return validator(value, path);
    },
    optional(): SchemaType<T | undefined> {
      return createSchema<T | undefined>((value, path) => {
        if (value === undefined || value === null) return undefined;
        return validator(value, path);
      });
    },
  };
}

/**
 * Lightweight zero-dependency schema builder for Content Collections.
 */
export const s = {
  string(): SchemaType<string> {
    return createSchema((value, path) => {
      if (typeof value !== "string") {
        throw new Error(`[Buntic Content Schema Error] "${path}" must be a string.`);
      }
      return value;
    });
  },
  number(): SchemaType<number> {
    return createSchema((value, path) => {
      if (typeof value !== "number" || Number.isNaN(value)) {
        throw new Error(`[Buntic Content Schema Error] "${path}" must be a number.`);
      }
      return value;
    });
  },
  boolean(): SchemaType<boolean> {
    return createSchema((value, path) => {
      if (typeof value !== "boolean") {
        throw new Error(`[Buntic Content Schema Error] "${path}" must be a boolean.`);
      }
      return value;
    });
  },
  date(): SchemaType<Date> {
    return createSchema((value, path) => {
      const d = value instanceof Date ? value : new Date(String(value));
      if (value === undefined || value === null || Number.isNaN(d.getTime())) {
        throw new Error(`[Buntic Content Schema Error] "${path}" must be a valid date.`);
      }
      return d;
    });
  },
  enum<const T extends readonly string[]>(values: T): SchemaType<T[number]> {
    return createSchema((value, path) => {
      if (typeof value !== "string" || !values.includes(value)) {
        throw new Error(
          `[Buntic Content Schema Error] "${path}" must be one of: ${values.join(", ")}.`
        );
      }
      return value as T[number];
    });
  },
  array<T>(itemSchema: SchemaType<T>): SchemaType<T[]> {
    return createSchema((value, path) => {
      if (!Array.isArray(value)) {
        throw new Error(`[Buntic Content Schema Error] "${path}" must be an array.`);
      }
      return value.map((item, idx) => itemSchema.parse(item, `${path}[${idx}]`));
    });
  },
  object<TShape extends Record<string, SchemaType<any>>>(
    shape: TShape
  ): SchemaType<{ [K in keyof TShape]: TShape[K] extends SchemaType<infer U> ? U : never }> {
    return createSchema((value, path) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error(`[Buntic Content Schema Error] "${path}" must be an object.`);
      }
      const record = value as Record<string, unknown>;
      const out: Record<string, unknown> = { ...record };
      for (const [key, fieldSchema] of Object.entries(shape)) {
        out[key] = fieldSchema.parse(record[key], `${path}.${key}`);
      }
      return out as { [K in keyof TShape]: TShape[K] extends SchemaType<infer U> ? U : never };
    });
  },
  optional<T>(schema: SchemaType<T>): SchemaType<T | undefined> {
    return schema.optional();
  },
};

export type CollectionValidator<T> = SchemaType<T> | ((raw: Record<string, unknown>) => T);

export interface CollectionDefinition<T extends Record<string, unknown> = Record<string, unknown>> {
  /** Directory relative to project root or content dir */
  dir?: string;
  /** Schema validator (`s.object(...)` or custom function) */
  schema?: CollectionValidator<T>;
  /** Markdown parsing options */
  markdown?: MarkdownOptions;
}

export interface CollectionEntry<TData extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  slug: string;
  collection: string;
  filePath: string;
  data: TData;
  body: string;
  html: string;
  headings: MarkdownHeading[];
  excerpt: string;
  wordCount: number;
  readingTime: number;
}

export interface GetCollectionOptions<TData extends Record<string, unknown> = Record<string, unknown>> {
  rootDir?: string;
  contentDir?: string;
  includeDrafts?: boolean;
  schema?: CollectionValidator<TData>;
  filter?: (entry: CollectionEntry<TData>) => boolean;
  sort?: (a: CollectionEntry<TData>, b: CollectionEntry<TData>) => number;
  markdown?: MarkdownOptions;
}

export function defineCollection<T extends Record<string, unknown> = Record<string, unknown>>(
  def: CollectionDefinition<T>
): CollectionDefinition<T> {
  return def;
}

function resolveDefaultContentDir(rootDir: string): string {
  const srcContent = join(rootDir, "src", "content");
  if (existsSync(srcContent) && statSync(srcContent).isDirectory()) {
    return srcContent;
  }
  return join(rootDir, "content");
}

function resolveCoLocatedFrontmatterImages(
  data: Record<string, unknown>,
  entryFilePath: string,
  rootDir: string
): Record<string, unknown> {
  const entryDir = dirname(entryFilePath);
  const srcRoot = join(rootDir, "src");
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(data)) {
    if (typeof v === "string" && (v.startsWith("./") || v.startsWith("../"))) {
      const absTarget = resolve(entryDir, v);
      if (existsSync(absTarget)) {
        const relToSrc =
          existsSync(srcRoot) && absTarget.startsWith(srcRoot)
            ? relative(srcRoot, absTarget).replace(/\\/g, "/")
            : relative(rootDir, absTarget).replace(/\\/g, "/");
        out[k] = `/${relToSrc}`;
        continue;
      }
    }
    out[k] = v;
  }

  return out;
}

async function loadContentConfig(rootDir: string): Promise<Record<string, CollectionDefinition<any>>> {
  const candidates = [
    join(rootDir, "src", "content.config.ts"),
    join(rootDir, "src", "content.config.js"),
    join(rootDir, "content.config.ts"),
    join(rootDir, "content.config.js"),
  ];

  for (const cand of candidates) {
    if (existsSync(cand)) {
      const mod = await import(`${cand}?t=${Date.now()}`);
      const collections = mod.collections ?? mod.default?.collections ?? mod.default;
      if (collections && typeof collections === "object") {
        return collections as Record<string, CollectionDefinition<any>>;
      }
    }
  }
  return {};
}

/**
 * Loads all `.md` entries from a named content collection (`src/content/<name>` or `content/<name>`),
 * applying optional schema validation, draft filtering, and co-located image resolution.
 */
export async function getCollection<TData extends Record<string, unknown> = Record<string, unknown>>(
  name: string,
  options: GetCollectionOptions<TData> = {}
): Promise<CollectionEntry<TData>[]> {
  const rootDir = options.rootDir ? resolve(options.rootDir) : findProjectRoot();
  const configDefs = await loadContentConfig(rootDir);
  const def = configDefs[name];

  const baseContentDir = options.contentDir
    ? resolve(rootDir, options.contentDir)
    : resolveDefaultContentDir(rootDir);
  const collectionDir = def?.dir ? resolve(rootDir, def.dir) : join(baseContentDir, name);

  if (!existsSync(collectionDir)) {
    return [];
  }

  const isDev =
    options.includeDrafts !== undefined
      ? options.includeDrafts
      : Boolean((globalThis as Record<string, unknown>).__BUNTIC_DEV_MODE__);

  const mdFiles = walkFiles(collectionDir, {
    ignoreDotfiles: true,
    filter: (_abs, entry) => entry.endsWith(".md") || entry.endsWith(".markdown"),
  });

  const schema = options.schema ?? def?.schema;
  const mdOpts = { ...def?.markdown, ...options.markdown };
  const entries: CollectionEntry<TData>[] = [];

  for (const filePath of mdFiles) {
    const raw = readFileSync(filePath, "utf8");
    const parsed = parseMarkdown<Record<string, unknown>>(raw, {
      ...mdOpts,
      filePath,
    });

    const isDraft = parsed.data.draft === true;
    if (isDraft && !isDev) {
      continue;
    }

    const withResolvedImages = resolveCoLocatedFrontmatterImages(parsed.data, filePath, rootDir);
    let validatedData: TData;
    if (schema) {
      if (typeof schema === "function") {
        validatedData = schema(withResolvedImages) as TData;
      } else {
        validatedData = schema.parse(withResolvedImages, `${name}/${relative(collectionDir, filePath)}`) as TData;
      }
    } else {
      validatedData = withResolvedImages as TData;
    }

    const relId = relative(collectionDir, filePath).replace(/\\/g, "/");
    const slug = relId.replace(/\.(md|markdown)$/i, "").replace(/\/index$/i, "");

    const entry: CollectionEntry<TData> = {
      id: relId,
      slug,
      collection: name,
      filePath,
      data: validatedData,
      body: parsed.body,
      html: parsed.html,
      headings: parsed.headings,
      excerpt: parsed.excerpt,
      wordCount: parsed.wordCount,
      readingTime: parsed.readingTime,
    };

    if (!options.filter || options.filter(entry)) {
      entries.push(entry);
    }
  }

  if (options.sort) {
    entries.sort(options.sort);
  } else {
    entries.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  return entries;
}

/**
 * Loads a single entry from a collection by `slug` or `id`.
 */
export async function getEntry<TData extends Record<string, unknown> = Record<string, unknown>>(
  name: string,
  slugOrId: string,
  options: GetCollectionOptions<TData> = {}
): Promise<CollectionEntry<TData> | undefined> {
  const entries = await getCollection<TData>(name, options);
  const cleanTarget = slugOrId.replace(/\.(md|markdown)$/i, "");
  return entries.find((e) => e.slug === cleanTarget || e.id === slugOrId);
}
