import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ResolvedConfig } from "../types.ts";
import { loadPublicEnv, isReservedNamespace } from "../env.ts";
import { logError, logWarn } from "../utils/logger.ts";
import { BunticTemplateError, formatTemplatePath } from "./errors.ts";
import type { VirtualFileSystem } from "./vfs.ts";

export type TemplateContext = Record<string, any>;

/**
 * Loads all JSON and TS/JS data files in `config.dataDir` into an in-memory map,
 * along with public environment variables under the reserved `"env"` namespace.
 */
export async function loadGlobalData(
  config: ResolvedConfig,
  vfs: VirtualFileSystem,
  options?: { cacheBust?: boolean }
): Promise<TemplateContext> {
  const data: TemplateContext = {};
  const publicEnv = loadPublicEnv(config.root);
  const publicConfig = {
    site: config.site,
    base: config.base,
    build: config.build,
    seo: config.seo,
    feeds: config.feeds,
  };
  const baseSite = config.site ? { ...config.site } : undefined;

  data["env"] = publicEnv;
  data["config"] = publicConfig;
  if (baseSite) {
    data["site"] = { ...baseSite };
  }

  if (!existsSync(config.dataDir)) {
    return data;
  }

  try {
    const entries = readdirSync(config.dataDir);
    for (const entry of entries) {
      if (entry.startsWith(".")) continue;

      let key = "";
      let isModule = false;
      let isJson = false;

      if (entry.endsWith(".json")) {
        key = entry.replace(/\.json$/, "");
        isJson = true;
      } else if (
        (entry.endsWith(".ts") || entry.endsWith(".js") || entry.endsWith(".mjs")) &&
        !entry.endsWith(".d.ts")
      ) {
        key = entry.replace(/\.(ts|js|mjs)$/, "");
        isModule = true;
      }

      if (!key) continue;

      if (isReservedNamespace(key)) {
        logWarn(
          `File "${entry}" in data/ conflicts with reserved namespace "${key}". File skipped.`
        );
        continue;
      }

      const fullPath = join(config.dataDir, entry);

      if (isJson) {
        try {
          const parsed = await vfs.readJson(fullPath);
          if (key === "site" && baseSite && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            data[key] = { ...baseSite, ...parsed };
          } else {
            data[key] = parsed;
          }
        } catch (err: unknown) {
          const relPath = formatTemplatePath(fullPath, config.root);
          throw new BunticTemplateError({
            message: `[Buntic Error] Failed to parse global JSON data file "${relPath}"`,
            location: { filePath: fullPath },
            projectRoot: config.root,
            cause: err,
            hint: `Check that "${relPath}" contains valid JSON syntax.`,
          });
        }
      } else if (isModule) {
        try {
          const importPath = options?.cacheBust ? `${fullPath}?t=${Date.now()}` : fullPath;
          const mod = await import(importPath);
          const loader = mod.default ?? mod.load ?? mod.getData;
          let loadedVal: unknown;
          if (typeof loader === "function") {
            loadedVal = await loader({ env: publicEnv, site: baseSite, config: publicConfig });
          } else if (loader !== undefined) {
            loadedVal = loader;
          } else {
            loadedVal = mod;
          }
          if (
            key === "site" &&
            baseSite &&
            loadedVal &&
            typeof loadedVal === "object" &&
            !Array.isArray(loadedVal)
          ) {
            data[key] = { ...baseSite, ...(loadedVal as Record<string, unknown>) };
          } else {
            data[key] = loadedVal;
          }
        } catch (err: unknown) {
          logError(`Failed to execute global data loader "${entry}"`, err);
          throw err;
        }
      }
    }
  } catch (err: unknown) {
    if (
      err instanceof BunticTemplateError ||
      (err instanceof Error && err.message.includes("[Buntic Error]"))
    ) {
      throw err;
    }
    // Ignored if data directory cannot be read
  }

  return data;
}
