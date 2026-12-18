import { join } from "node:path";
import { existsSync } from "node:fs";
import type { PageRouteInfo, ResolvedConfig } from "../types.ts";
import { escapeXml } from "../utils/html.ts";
import { logWarn } from "../utils/logger.ts";

function isExcludedFromSitemap(route: PageRouteInfo): boolean {
  if (route.isEndpoint) {
    return true;
  }
  const cleanUrl = route.urlPath.replace(/\/+$/, "");
  if (cleanUrl === "/404" || cleanUrl.endsWith("/404") || route.patternRelativePath === "404.html") {
    return true;
  }
  if (route.seo?.noindex === true || route.seo?.sitemap === false) {
    return true;
  }
  if (typeof route.seo?.sitemap === "object" && route.seo.sitemap.exclude === true) {
    return true;
  }
  return false;
}

export function generateSitemapXml(
  routes: PageRouteInfo[],
  config: ResolvedConfig
): string | null {
  if (config.seo?.sitemap === false) {
    return null;
  }

  // If user already has a sitemap.xml in public/, respect it
  const existingInPublic = join(config.publicDir, "sitemap.xml");
  if (existsSync(existingInPublic)) {
    return null;
  }

  const siteUrl = config.site?.url ? config.site.url.replace(/\/+$/, "") : "";
  if (!siteUrl) {
    if (routes.length > 0 && config.seo?.sitemap === true) {
      logWarn(
        `config.site.url is not defined; skipping sitemap.xml generation.`,
        "Buntic SEO Warning"
      );
    }
    return null;
  }

  const today = new Date().toISOString().split("T")[0];
  const includedRoutes = routes.filter((r) => !isExcludedFromSitemap(r));

  const urlsXml = includedRoutes.map((route) => {
    const loc = route.urlPath === "/" ? `${siteUrl}/` : `${siteUrl}${route.urlPath}`;
    const sitemapOpt = typeof route.seo?.sitemap === "object" ? route.seo.sitemap : {};
    const priority =
      sitemapOpt.priority !== undefined
        ? String(sitemapOpt.priority)
        : route.urlPath === "/"
          ? "1.0"
          : "0.8";
    const changefreq = sitemapOpt.changefreq || "weekly";
    let lastmod = today;
    if (sitemapOpt.lastmod) {
      const d =
        sitemapOpt.lastmod instanceof Date ? sitemapOpt.lastmod : new Date(sitemapOpt.lastmod);
      if (!isNaN(d.getTime())) {
        lastmod = d.toISOString().split("T")[0];
      }
    }

    return `  <url>
    <loc>${escapeXml(loc)}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>${escapeXml(changefreq)}</changefreq>
    <priority>${escapeXml(priority)}</priority>
  </url>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlsXml.join("\n")}
</urlset>
`;
}
