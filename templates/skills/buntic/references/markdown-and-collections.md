# 📝 Markdown Nativo, YAML Frontmatter y Content Collections

**Buntic `v0.7.0`** incorpora soporte nativo de cero dependencias para **Markdown** y **YAML** utilizando directamente las APIs integradas de **Bun (`>= 1.4`)**: `Bun.YAML` y `Bun.markdown`.

---

## 1. Páginas `.md` en `src/pages/`

Cualquier archivo `.md` dentro de `pages/` se compila automáticamente como ruta HTML:

```markdown
---
layout: ../layouts/post.html
title: "Cosecha de Primavera"
description: "Resumen de la temporada de miel cruda."
date: 2026-05-01
author: "Ana"
tags: [miel, temporada]
draft: false
---

# Cosecha de Primavera

Contenido en **Markdown GFM** con tablas, task lists y enlaces automáticos.

![Colmenar](./apiary.jpg)
```

### Características automáticas en páginas `.md`
- **Layout automático:** Si el frontmatter define `layout`, Buntic envuelve el HTML compilado dentro de `<layout src="...">...</layout>` y expone todos los campos del frontmatter + `content`, `html`, `headings`, `excerpt`, `wordCount` y `readingTime` en `props.*`.
- **SEO y Feeds:** `title`, `description`, `image`, `noindex`, `date`, `author` y `tags` se propagan automáticamente a `seo` y `feed`.
- **Borradores (`draft: true`):** Se muestran en `buntic dev` para previsualización y se excluyen automáticamente en `buntic build`.
- **Imágenes co-ubicadas:** Las imágenes relativas (`./apiary.jpg`, `../assets/foto.png`) en Markdown se convierten automáticamente en `<photo>` para generar WebP responsive anti-CLS.

---

## 2. Content Collections (`src/content/` y `getCollection`)

Para blogs, catálogos o documentación estructurada, organiza tus archivos `.md` en `src/content/<nombre>/` y consúmelos desde cualquier loader `.data.ts` o `data/*.ts`:

```ts
import { getCollection, getEntry, s } from "buntic";
import type { DynamicPaths } from "buntic";

const postSchema = s.object({
  title: s.string(),
  date: s.date(),
  cover: s.optional(s.string()),
  tags: s.optional(s.array(s.string())),
});

export default async function (): Promise<DynamicPaths> {
  const posts = await getCollection("blog", {
    schema: postSchema,
    sort: (a, b) => b.data.date.getTime() - a.data.date.getTime(),
  });

  return posts.map((post) => ({
    params: { slug: post.slug },
    props: { post },
    seo: {
      title: post.data.title,
      description: post.excerpt,
      type: "article",
      publishedTime: post.data.date,
    },
  }));
}
```

### Esquemas opcionales (`src/content.config.ts`)
Puedes centralizar tus colecciones en `src/content.config.ts`:

```ts
import { defineCollection, s } from "buntic";

export const collections = {
  blog: defineCollection({
    schema: s.object({
      title: s.string(),
      date: s.date(),
      draft: s.optional(s.boolean()),
    }),
  }),
};
```

### Validador ligero integrado (`s`)
Sin necesidad de instalar Zod:
- `s.string()`, `s.number()`, `s.boolean()`, `s.date()` (convierte strings ISO a `Date`)
- `s.enum(["a", "b"])`
- `s.array(schema)`
- `s.object({ ... })`
- `s.optional(schema)` o `.optional()`

---

## 3. API `parseMarkdown()`

También puedes parsear strings Markdown directamente en loaders o endpoints:

```ts
import { parseMarkdown } from "buntic";

const { data, html, headings, excerpt, wordCount, readingTime } = parseMarkdown(rawText);
```

- `headings`: array `{ level, id, text }` con IDs normalizados sin tildes (ideal para generar tablas de contenidos).
- En plantillas HTML, inyecta el cuerpo compilado usando sintaxis raw: `{{{ props.post.html }}}` o `{{ props.post.html | raw }}`.
