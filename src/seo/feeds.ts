import { join } from "node:path";
import { existsSync } from "node:fs";
import type { PageRouteInfo, ResolvedConfig } from "../types.ts";
import { escapeXml } from "../utils/html.ts";
import { logWarn } from "../utils/logger.ts";

export interface ResolvedFeedEntry {
  title: string;
  description: string;
  date: Date;
  author?: string;
  url: string;
  categories?: string[];
  content?: string;
  image?: string;
}

export function extractFeedEntries(
  routes: PageRouteInfo[],
  config: ResolvedConfig
): ResolvedFeedEntry[] {
  const siteUrl = config.site?.url ? config.site.url.replace(/\/+$/, "") : "";
  const entries: ResolvedFeedEntry[] = [];

  for (const route of routes) {
    if (route.feed) {
      const feed = route.feed;
      const fullUrl = siteUrl ? `${siteUrl}${route.urlPath}` : route.urlPath;

      let dateObj: Date;
      if (feed.date instanceof Date) {
        dateObj = feed.date;
      } else if (typeof feed.date === "string") {
        dateObj = new Date(feed.date);
      } else {
        dateObj = new Date();
      }

      let resolvedImage = feed.image;
      if (resolvedImage && resolvedImage.startsWith("/") && siteUrl) {
        resolvedImage = `${siteUrl}${resolvedImage}`;
      }

      entries.push({
        title: feed.title,
        description: feed.description || "",
        date: isNaN(dateObj.getTime()) ? new Date() : dateObj,
        author: feed.author,
        url: feed.url || fullUrl,
        categories: feed.categories,
        content: feed.content,
        image: resolvedImage,
      });
    }
  }

  // Sort descending (newest first)
  entries.sort((a, b) => b.date.getTime() - a.date.getTime());

  const limit = config.feeds?.limit || 20;
  return entries.slice(0, limit);
}

export function generateRss2Xml(
  routes: PageRouteInfo[],
  config: ResolvedConfig
): string | null {
  if (config.feeds?.rss === false) {
    return null;
  }
  if (config.feeds && config.feeds.rss === undefined && config.feeds.atom !== undefined) {
    return null;
  }

  // If user already has an RSS file in public/, respect it
  const rssFilename =
    typeof config.feeds?.rss === "string" ? config.feeds.rss : "rss.xml";
  const existingInPublic = join(config.publicDir, rssFilename);
  if (existsSync(existingInPublic)) {
    return null;
  }

  const entries = extractFeedEntries(routes, config);
  if (entries.length === 0 && !config.feeds?.rss) {
    return null; // Don't generate empty feed unless explicitly configured
  }

  const siteUrl = config.site?.url ? config.site.url.replace(/\/+$/, "") : "";
  if (!siteUrl) {
    logWarn(
      `config.site.url is not defined; RSS feed "${rssFilename}" will contain relative links.`,
      "Buntic SEO Warning"
    );
  }
  const title = config.feeds?.title || config.site?.title || "Feed RSS";
  const description = config.feeds?.description || config.site?.description || "";
  const now = new Date().toUTCString();
  const hasContent = entries.some((e) => Boolean(e.content));

  const itemsXml = entries.map((entry) => {
    const categoriesXml = (entry.categories || [])
      .map((cat) => `\n      <category>${escapeXml(cat)}</category>`)
      .join("");
    const contentXml = entry.content
      ? `\n      <content:encoded><![CDATA[${entry.content.replace(/\]\]>/g, "]]]]><![CDATA[>")}]]></content:encoded>`
      : "";
    const enclosureXml = entry.image
      ? `\n      <enclosure url="${escapeXml(entry.image)}" length="0" type="${entry.image.endsWith(".png") ? "image/png" : entry.image.endsWith(".webp") ? "image/webp" : "image/jpeg"}" />`
      : "";

    return `    <item>
      <title>${escapeXml(entry.title)}</title>
      <link>${escapeXml(entry.url)}</link>
      <guid isPermaLink="true">${escapeXml(entry.url)}</guid>
      <pubDate>${entry.date.toUTCString()}</pubDate>
      <description>${escapeXml(entry.description)}</description>${
        entry.author ? `\n      <author>${escapeXml(entry.author)}</author>` : ""
      }${categoriesXml}${contentXml}${enclosureXml}
    </item>`;
  });

  const contentNs = hasContent ? ` xmlns:content="http://purl.org/rss/1.0/modules/content/"` : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"${contentNs}>
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(siteUrl || "/")}</link>
    <description>${escapeXml(description)}</description>
    <lastBuildDate>${now}</lastBuildDate>
    <atom:link href="${escapeXml(siteUrl)}/${escapeXml(rssFilename)}" rel="self" type="application/rss+xml"/>
${itemsXml.join("\n")}
  </channel>
</rss>
`;
}

export function generateAtomXml(
  routes: PageRouteInfo[],
  config: ResolvedConfig
): string | null {
  if (config.feeds?.atom === false) {
    return null;
  }
  if (config.feeds && config.feeds.atom === undefined && config.feeds.rss !== undefined) {
    return null;
  }

  // If user already has an Atom feed file in public/, respect it
  const atomFilename =
    typeof config.feeds?.atom === "string" ? config.feeds.atom : "atom.xml";
  const existingInPublic = join(config.publicDir, atomFilename);
  if (existsSync(existingInPublic)) {
    return null;
  }

  const entries = extractFeedEntries(routes, config);
  if (entries.length === 0 && !config.feeds?.atom) {
    return null; // Don't generate empty feed unless explicitly configured
  }

  const siteUrl = config.site?.url ? config.site.url.replace(/\/+$/, "") : "";
  if (!siteUrl) {
    logWarn(
      `config.site.url is not defined; Atom feed "${atomFilename}" will contain relative links.`,
      "Buntic SEO Warning"
    );
  }
  const title = config.feeds?.title || config.site?.title || "Feed Atom";
  const updated = (entries[0]?.date || new Date()).toISOString();

  const entriesXml = entries.map((entry) => {
    const categoriesXml = (entry.categories || [])
      .map((cat) => `\n    <category term="${escapeXml(cat)}"/>`)
      .join("");
    const contentXml = entry.content
      ? `\n    <content type="html">${escapeXml(entry.content)}</content>`
      : "";
    const enclosureXml = entry.image
      ? `\n    <link rel="enclosure" href="${escapeXml(entry.image)}"/>`
      : "";

    return `  <entry>
    <id>${escapeXml(entry.url)}</id>
    <title>${escapeXml(entry.title)}</title>
    <link href="${escapeXml(entry.url)}" rel="alternate"/>
    <updated>${entry.date.toISOString()}</updated>
    <summary>${escapeXml(entry.description)}</summary>${
      entry.author ? `\n    <author><name>${escapeXml(entry.author)}</name></author>` : ""
    }${categoriesXml}${contentXml}${enclosureXml}
  </entry>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${escapeXml(siteUrl || "/")}</id>
  <title>${escapeXml(title)}</title>
  <updated>${updated}</updated>
  <link href="${escapeXml(siteUrl || "/")}" rel="alternate"/>
  <link href="${escapeXml(siteUrl)}/${escapeXml(atomFilename)}" rel="self" type="application/atom+xml"/>
${entriesXml.join("\n")}
</feed>
`;
}
