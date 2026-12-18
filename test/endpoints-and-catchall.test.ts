import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveConfig } from "../src/config.ts";
import { Builder } from "../src/builder/builder.ts";
import { validateRouteParams } from "../src/router/routes.ts";
import { startDevServer } from "../src/server/dev.ts";

const TEST_DIR = join(import.meta.dir, ".tmp-endpoints-catchall");

describe("Catch-All [...slug] Routes & Non-HTML Endpoints", () => {
  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true });
    mkdirSync(join(TEST_DIR, "src/pages/docs"), { recursive: true });
    mkdirSync(join(TEST_DIR, "src/pages/files"), { recursive: true });
  });

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true });
  });

  test("validates catch-all [...slug] params allowing slashes but blocking traversal", () => {
    const valid = validateRouteParams(["slug"], { slug: "/guias/intro/paso-1/" }, "loader.ts", "docs/[...slug].html");
    expect(valid.slug).toBe("guias/intro/paso-1");

    expect(() =>
      validateRouteParams(["slug"], { slug: "guias/../secret" }, "loader.ts", "docs/[...slug].html")
    ).toThrow(/path traversal/);
  });

  test("builds catch-all HTML routes and static/dynamic non-HTML endpoints excluding them from sitemap", async () => {
    writeFileSync(join(TEST_DIR, "src/pages/index.html"), "<h1>Home</h1>");

    writeFileSync(
      join(TEST_DIR, "src/pages/docs/[...slug].html"),
      `<article data-slug="{{ params.slug }}"><h1>{{ props.title }}</h1></article>`
    );
    writeFileSync(
      join(TEST_DIR, "src/pages/docs/[...slug].data.ts"),
      `export default async function() {
        return [
          { params: { slug: "intro/getting-started" }, props: { title: "Getting Started" } }
        ];
      }`
    );

    writeFileSync(
      join(TEST_DIR, "src/pages/search.json.ts"),
      `export async function GET({ site }: any) {
        return { siteUrl: site?.url, items: ["a", "b"] };
      }`
    );

    writeFileSync(
      join(TEST_DIR, "src/pages/files/[...name].txt.ts"),
      `export function getStaticPaths() {
        return [{ params: { name: "nested/hello" }, props: { msg: "Hello World" } }];
      }
      export function GET({ params, props }: any) {
        return new Response(params.name + ":" + props.msg, {
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }`
    );

    const config = await resolveConfig(TEST_DIR, {
      site: { url: "https://example.com", title: "Test" },
      seo: { sitemap: true },
    });
    const builder = new Builder(config);
    const result = await builder.build();

    expect(result.success).toBe(true);
    expect(existsSync(join(TEST_DIR, "dist/docs/intro/getting-started/index.html"))).toBe(true);
    expect(existsSync(join(TEST_DIR, "dist/search.json"))).toBe(true);
    expect(existsSync(join(TEST_DIR, "dist/files/nested/hello.txt"))).toBe(true);

    const json = await Bun.file(join(TEST_DIR, "dist/search.json")).json();
    expect(json).toEqual({ siteUrl: "https://example.com", items: ["a", "b"] });

    const txt = await Bun.file(join(TEST_DIR, "dist/files/nested/hello.txt")).text();
    expect(txt).toBe("nested/hello:Hello World");

    const sitemap = await Bun.file(join(TEST_DIR, "dist/sitemap.xml")).text();
    expect(sitemap).toContain("/docs/intro/getting-started");
    expect(sitemap).not.toContain("/search.json");
    expect(sitemap).not.toContain("/files/nested/hello.txt");
  });

  test("serves endpoints and catch-all routes in dev server", async () => {
    writeFileSync(
      join(TEST_DIR, "src/pages/api.json.ts"),
      `export default function() { return { ok: true }; }`
    );

    const config = await resolveConfig(TEST_DIR, { port: 0 });
    const dev = startDevServer(config);
    try {
      const res = await fetch(`http://localhost:${dev.port}/api.json`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(await res.json()).toEqual({ ok: true });
    } finally {
      dev.stop();
    }
  });
});
