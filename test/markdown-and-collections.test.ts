import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveConfig } from "../src/config.ts";
import { Builder } from "../src/builder/builder.ts";
import { parseMarkdown } from "../src/content/markdown.ts";
import { defineCollection, getCollection, getEntry, s } from "../src/content/collections.ts";

const TEST_DIR = join(import.meta.dir, ".tmp-markdown-collections");

describe("Native Markdown, YAML Frontmatter & Content Collections", () => {
  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true });
    mkdirSync(TEST_DIR, { recursive: true });
  });

  afterEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true });
  });

  test("parses YAML frontmatter and GFM Markdown with normalized heading IDs, TOC, excerpt & readingTime", () => {
    const md = `---
title: "Miel de Azahar"
tags:
  - miel
  - cruda
price: 18.5
---

# Introducción

Primer párrafo de prueba sobre **miel cruda** y colmenas.

## Sección de Producción

| Tipo | Peso |
| --- | --- |
| Frasco | 500g |

- [x] Sin filtrar
- [ ] Envasado

![Tarro](./jar.jpg)
`;

    const res = parseMarkdown(md);
    expect(res.data.title).toBe("Miel de Azahar");
    expect(res.data.tags).toEqual(["miel", "cruda"]);
    expect(res.data.price).toBe(18.5);
    expect(res.headings).toEqual([
      { level: 1, id: "introduccion", text: "Introducción" },
      { level: 2, id: "seccion-de-produccion", text: "Sección de Producción" },
    ]);
    expect(res.html).toContain(`<h2 id="seccion-de-produccion">Sección de Producción</h2>`);
    expect(res.html).toContain("<table>");
    expect(res.html).toContain(`<photo src="./jar.jpg" alt="Tarro" />`);
    expect(res.excerpt).toContain("Primer párrafo de prueba sobre miel cruda y colmenas.");
    expect(res.wordCount).toBeGreaterThan(10);
    expect(res.readingTime).toBeGreaterThanOrEqual(1);
  });

  test("loads Content Collections with schema validation, draft filtering, and co-located images", async () => {
    const blogDir = join(TEST_DIR, "src/content/blog");
    mkdirSync(join(blogDir, "cosecha"), { recursive: true });

    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    writeFileSync(join(blogDir, "cosecha/cover.png"), Buffer.from(pngBase64, "base64"));

    writeFileSync(
      join(blogDir, "cosecha/index.md"),
      `---
title: "Cosecha de Primavera"
date: 2026-05-01
cover: "./cover.png"
tags: [primavera, flores]
---

Texto del artículo publicado.
`
    );

    writeFileSync(
      join(blogDir, "borrador.md"),
      `---
title: "Borrador secreto"
date: 2026-05-02
draft: true
---

No debería aparecer en producción.
`
    );

    const schema = s.object({
      title: s.string(),
      date: s.date(),
      cover: s.optional(s.string()),
      tags: s.optional(s.array(s.string())),
    });

    const prodEntries = await getCollection("blog", { rootDir: TEST_DIR, schema });
    expect(prodEntries.length).toBe(1);
    expect(prodEntries[0].slug).toBe("cosecha");
    expect(prodEntries[0].data.title).toBe("Cosecha de Primavera");
    expect(prodEntries[0].data.date).toBeInstanceOf(Date);
    expect(prodEntries[0].data.cover).toBe("/content/blog/cosecha/cover.png");

    const withDrafts = await getCollection("blog", {
      rootDir: TEST_DIR,
      schema,
      includeDrafts: true,
    });
    expect(withDrafts.length).toBe(2);

    const single = await getEntry("blog", "cosecha", { rootDir: TEST_DIR, schema });
    expect(single?.data.title).toBe("Cosecha de Primavera");

    // Verify schema validation throws clear error on invalid data
    writeFileSync(join(blogDir, "invalido.md"), "---\ntitle: 123\ndate: 2026-01-01\n---\nBody");
    await expect(getCollection("blog", { rootDir: TEST_DIR, schema })).rejects.toThrow(
      /Buntic Content Schema Error/
    );
    expect(defineCollection({ schema })).toHaveProperty("schema");
  });

  test("builds pages/*.md routes with layouts, frontmatter props, SEO, and skips drafts", async () => {
    mkdirSync(join(TEST_DIR, "src/pages/notas"), { recursive: true });
    mkdirSync(join(TEST_DIR, "src/layouts"), { recursive: true });

    writeFileSync(
      join(TEST_DIR, "src/layouts/doc.html"),
      `<!doctype html><html><head><meta charset="utf-8"></head><body><article data-title="{{ props.title }}"><slot></slot></article></body></html>`
    );

    writeFileSync(
      join(TEST_DIR, "src/pages/notas/guia.md"),
      `---
layout: ../../layouts/doc.html
title: "Guía Rápida"
description: "Cómo usar Buntic con Markdown"
---

# Hola Markdown

Contenido de la guía.
`
    );

    writeFileSync(
      join(TEST_DIR, "src/pages/notas/oculta.md"),
      `---
title: "Oculta"
draft: true
---

Borrador.
`
    );

    const config = await resolveConfig(TEST_DIR, {
      site: { url: "https://example.com", title: "Docs" },
    });
    const builder = new Builder(config);
    const result = await builder.build();

    expect(result.success).toBe(true);
    expect(result.pagesCount).toBe(1);

    const outPath = join(TEST_DIR, "dist/notas/guia/index.html");
    expect(existsSync(outPath)).toBe(true);
    expect(existsSync(join(TEST_DIR, "dist/notas/oculta/index.html"))).toBe(false);

    const html = await Bun.file(outPath).text();
    expect(html).toContain(`<article data-title="Guía Rápida">`);
    expect(html).toContain(`<h1 id="hola-markdown">Hola Markdown</h1>`);
    expect(html).toContain(`<title>Guía Rápida</title>`);
  });
});
