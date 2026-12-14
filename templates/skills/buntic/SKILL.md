---
name: buntic
description: >-
  Guía experta para crear, desarrollar, compilar y mantener sitios web estáticos utilizando
  Buntic, el generador de sitios estáticos de cero dependencias externas nativo para Bun.
  Activar cuando el usuario pida crear o modificar páginas, layouts, componentes, loaders de datos
  dinámicos (.data.ts), optimización de imágenes (<photo>), metadatos SEO (<seo>), Web Components,
  estilos scoped o loaders de almacenamiento (storage/*.ts) en un proyecto Buntic.
---

# ⚡ Skill: Desarrollo de Sitios con Buntic

Esta skill proporciona las directrices maestras, sintaxis declarativa y reglas de arquitectura para desarrollar sitios web estáticos de máximo rendimiento con **Buntic**.

---

## 🛑 Reglas de Oro de Buntic

1. **Cero Dependencias Externas ni `package.json` obligatorio:** No instales paquetes de npm (`sharp`, `@aws-sdk`, `pg`, `ioredis`, `better-sqlite3`, etc.). Utiliza exclusivamente las APIs nativas de Bun (`>=1.4.0`: `Bun.Image`, `Bun.S3Client`, `bun:sqlite`, `Bun.sql`, `RedisClient`, `Bun.build`) y los módulos integrados de Buntic (`defineConfig`, `createOrasStorage`, `OrasClient`). Los proyectos creados con `buntic init` funcionan directamente con el CLI global y solo necesitan `tsconfig.json` (los tipos se sincronizan automáticamente en `.buntic/types/`).
2. **URLs Limpias por Archivo:** Cada archivo en `pages/` genera una URL limpia sin extensión `.html` (ej. `pages/acerca.html` &rarr; `/acerca` &rarr; `dist/acerca/index.html`).
3. **Usa `&` para estilizar el elemento raíz en Scoped CSS:** Tanto en `<style scoped>` como en archivos `.css` hermanos (`.html` + `.css`), todo selector **sin `&`** (o `:host`) se compila como descendiente (`.bs-xxxx .clase`) y **NO aplica al elemento raíz**. Para estilizar la raíz o sus estados escribe siempre `& { ... }`, `&:hover { ... }`, `&:hover .hijo { ... }` o `&.activo { ... }` — nunca `.clase-raiz { ... }`.
4. **Raíz Única en Componentes y Regla 1:1 de Web Components:** Todo componente `.html` y `.svg` debe tener **un único elemento raíz** (tener 0 o >1 elementos raíz lanza `BunticTemplateError`). Los atributos `class` (fusionado y deduplicado), `style` (concatenado), `id`, `role`, `data-*` y `aria-*` pasados en `<component>` se aplican automáticamente a la raíz (salvo que el template los interpole con `{{ ... }}`); el resto de atributos (`title`, `msg`, etc.) quedan como props de datos. Para Web Components: un archivo `.ts`/`.js` por tag (`counter-button.ts` &rarr; `<counter-button>`), y su `.html` hermano puede usar opcionalmente `<template class="...">` como raíz única explícita para fusionar clases/atributos al host (si se omite `<template>`, la raíz queda implícita).
5. **Espacios de Nombres Reservados y Acceso a Loaders:** `params`, `props`, `env`, `$`, `seo`, `feed`. No los uses como identificadores en `data/*.json`. En plantillas HTML, los datos devueltos por un loader `.data.ts` (estático o dinámico) se consumen siempre bajo `props.*` (ej. `{{ props.product.name }}`, `<each in="props.featured">`, `{{ props.page.currentPage }}`), los parámetros de ruta bajo `params.*` y claves raíz con caracteres especiales vía `$['clave-con-guion']`.
6. **No uses `<img>` crudo cuando optimices ni `<photo>` para SVG:** Usa `<photo>` exclusivamente para imágenes rasterizadas (compresión WebP, dimensiones anti-CLS automáticas y `srcset`). Para gráficos vectoriales SVG usa `<component src="...svg" />` cuando necesites estilizarlos inline (colores vía `currentColor`, clases o accesibilidad) o `<img src="/icono.svg">` apuntando a `public/` para SVGs estáticos externos.
7. **No dupliques metadatos en `<head>`:** Usa la etiqueta `<seo>` en la página o el objeto `seo` en el loader hermano para que Buntic genere los metatags OpenGraph, Twitter y canonical consolidados.
8. **Tokens de color en variables CSS:** Centraliza colores en un archivo dedicado (ej. `src/styles/colors.css` importado con `@import "./colors.css";` desde `src/styles/main.css`) y evita colores hardcodeados en componentes y páginas.

---

## 📁 Estructura Estándar de un Proyecto

Buntic detecta automáticamente si el proyecto utiliza la estructura moderna `src/` (recomendada) o una estructura plana en la raíz del proyecto:

```text
mi-proyecto/
├── src/                  # Directorio de fuentes principal (auto-detectado)
│   ├── pages/            # Enrutamiento: cada .html es una ruta pública
│   │   ├── index.html    # -> /
│   │   ├── index.data.ts # Loader co-ubicado para página estática (opcional)
│   │   ├── index.css     # CSS hermano scoped de la página (opcional)
│   │   ├── about.html    # -> /about
│   │   └── blog/
│   │       ├── [slug].html     # Plantilla con parámetro dinámico
│   │       └── [slug].data.ts  # Loader hermano co-ubicado
│   ├── layouts/          # Plantillas base que envuelven páginas con <slot>
│   │   └── main.html
│   ├── components/       # Componentes HTML estáticos y Web Components
│   │   ├── card.html     # Componente HTML reutilizable
│   │   ├── card.css      # CSS hermano scoped (requiere raíz única y uso de "&")
│   │   ├── counter.ts    # Lógica cliente del Web Component <counter>
│   │   ├── counter.html  # Estructura Declarative Shadow DOM
│   │   └── counter.css   # Estilos encapsulados Shadow DOM (:host o &)
│   ├── icons/            # Iconos SVG para inclusión inline con <component>
│   │   ├── clipboard.svg # Icono SVG estándar (fill="currentColor", etc.)
│   │   └── clipboard.css # CSS hermano scoped para el icono (opcional)
│   ├── data/             # Almacén global de datos en RAM (JSON, TS, SQL, Redis)
│   │   └── site.json     # Disponible globalmente como {{ site.title }}
│   ├── storage/          # Loaders de objetos remotos (S3, R2, MinIO, OCI Registry)
│   │   ├── oci.ts        # createOrasStorage({ hostname: "localhost:5000", ... })
│   │   └── s3.ts         # export default async function(key) { ... }
│   ├── styles/           # Hojas de estilo globales (main.css + colors.css)
│   │   ├── colors.css    # Variables CSS (:root { --color-*: ... })
│   │   └── main.css      # @import "./colors.css"; + estilos globales de layout
│   └── public/           # Assets estáticos copiados directamente a dist/
│       └── favicon.ico
├── docs/                 # Documentación técnica del proyecto (opcional)
├── scripts/              # Scripts de mantenimiento o utilidades (opcional)
├── dist/                 # Directorio de salida generado por la compilación
└── buntic.config.ts    # Configuración del sitio (site, seo, feeds)
```

> [!TIP]
> Tanto en desarrollo como en producción, las rutas absolutas como `/styles/main.css` o `/components/card.html` son resueltas de forma transparente verificando tanto la raíz como `src/`.

---

## 🏷️ Catálogo de Etiquetas Declarativas

### 1. Layouts y Slots (`<layout>` y `<slot>`)
```html
<!-- En pages/index.html -->
<layout src="../layouts/main.html">
  <span slot="title">Inicio | Mi Sitio</span>
  <main>
    <h1>Bienvenido</h1>
  </main>
</layout>
```

### 2. Componentes (`<component>`)
Todos los componentes soportan **anidamiento arbitrario** (`<component>` dentro de `<component>`, con `<style scoped>` arriba o debajo de `<slot>`), exigen **raíz única** y fusionan `class`, `style`, `id`, `role`, `data-*` y `aria-*` sobre el elemento raíz:
```html
<!-- Componente estático HTML (clases y data-* fusionados en la raíz; múltiples slots nombrados con slot="...") -->
<component src="../components/card.html" class="featured" data-id="1" title="Rápido" description="Sin dependencias">
  <class is="isPrimary">primary<else>secondary</else></class>
  <button slot="actions">Guardar</button>
  <button slot="actions">Publicar</button>
  <component src="../components/button.html" class="primary">Ver más</component>
</component>

<!-- Componente SVG inline con fusión de clases, accesibilidad y dimensiones -->
<component src="../icons/clipboard.svg" class="badge-icon" aria-hidden="true" />

<!-- Web Component cliente interactivo (navegable con Ctrl + Click; fusiona con <template class="..."> si existe) -->
<component src="../components/counter-button.ts" id="contador" class="lg" />
```

> [!NOTE]
> - En plantillas `.html` de Web Components, si usas `<template class="base">...</template>` como raíz única explícita, sus atributos (`class`, `style`, `id`, `role`, `data-*`, `aria-*`) se fusionan con el elemento host `<counter-button class="base lg">`, y cualquier `<style scoped>` directo bajo `<template>` compila `&` a `:host` (`&.active` → `:host(.active)`, `&:hover` → `:host(:hover)`). Si omites `<template>`, todo el HTML se trata dentro de un `<template shadowrootmode="open">` implícito.
> - Cuando se usa `<component src="...svg">`, el SVG se inserta inline en el DOM y sus estilos scoped se mantienen aislados en `<template shadowrootmode="open">` cuando se usa dentro de un Web Component.

### 3. Imágenes Optimizadas (`<photo>`)
Transformada automáticamente a `<img>` con WebP, `loading="lazy"`, `decoding="async"` y dimensiones físicas anti-CLS:
```html
<!-- Imagen local básica -->
<photo src="/images/hero.png" alt="Hero" class="banner" />

<!-- Imagen responsiva con multi-ancho -->
<photo src="./foto.jpg" widths="400,800,1200" sizes="(min-width: 768px) 50vw, 100vw" alt="Foto" />

<!-- Imagen remota desde storage loader (S3 / R2) -->
<photo key="productos/zapato.png" alt="Zapato" widths="300,600" />
```

### 4. Metadatos SEO y Tarjetas Sociales (`<seo>`)
Inyecta en `<head>` el `<title>`, `<link rel="canonical">`, OpenGraph y Twitter Cards:
```html
<seo 
  title="Contacto | Mi Empresa" 
  description="Ponte en contacto con nuestro equipo."
  image="/images/contacto-hero.png" 
/>

<!-- O con tarjeta social generada a 1200x630 WebP desde S3: -->
<seo title="Catálogo" image-key="banners/catalogo.jpg" />
```

### 5. Bucles e Iteración (`<each>` y fallbacks `<none>`, `<else>`, `<default>`)
```html
<!-- Con Auto-spread automático de claves a las props del componente -->
<each src="../data/features.json">
  <component src="../components/card.html" />
</each>

<!-- Con alias explícito y fallbacks -->
<each in="site.navLinks" as="link">
  <a href="{{ link.url }}">{{ link.label }}</a>
  <none><p>Sin enlaces disponibles.</p></none>
  <else><p>Menú no definido.</p></else>
</each>

<!-- Fallback universal (<default> cubre tanto lista vacía como undefined/null) -->
<each in="props.items">
  <li>{{ name }}</li>
  <default><p>Nada que mostrar.</p></default>
</each>
```

### 6. Decisiones, Clases Dinámicas y Expresiones (`<if>`, `<unless>`, `<match>`, `<class>` y `{{ ... }}`)
Todas las etiquetas de control de flujo son de **una sola palabra** (sin guiones, evitando colisiones con Web Components) y soportan **expresiones seguras en `is="..."` y `{{ ... }}`** (sin `eval`: `!`, `===`, `!==`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `&&`, `||`, `??`, `? :`, paréntesis, acceso `[...]` / `$['clave']`, rutas anidadas y `.length`; con *truthiness* híbrido donde `0` y `[]` son *falsy*) así como **atributos literales tipados estrictos** (`string`, `number`, `boolean`, `min`, `max`):

```html
<!-- Atributo condicional: elimina la etiqueta si la expresión es falsa -->
<span class="badge" if="badge">{{ badge }}</span>
<span class="count" if="items.length > 0 && !isHidden">{{ items.length }}</span>

<!-- Bloque condicional con expresiones seguras y <else> -->
<if is="age >= 18 && age <= 30">
  <span>Adulto joven</span>
  <else>
    <span>Fuera de rango</span>
  </else>
</if>

<!-- Atributos tipados / rango (verificación estricta de tipo, solo literales) -->
<if is="age" number="0"><span>Recién nacido</span></if>
<if is="age" min="18" max="30"><span>Adulto joven</span></if>
<if is="role" string="admin"><span>Admin</span></if>
<if is="active" boolean="true"><span>Activo</span></if>

<!-- Inverso declarativo con <unless> -->
<unless is="props.product.inStock">
  <span class="out-of-stock">Agotado</span>
</unless>

<!-- Selección múltiple con <match>/<case> (primera coincidencia gana) -->
<match is="age">
  <case number="0">Recién nacido</case>
  <case min="1" max="17">Menor de edad</case>
  <case min="18" max="64">Adulto</case>
  <case min="65">Adulto mayor</case>
  <none>Otro valor</none>
  <else>Edad no definida</else>
</match>

<!-- Fallback universal <default> en <match> (cubre <else> y <none>) -->
<match is="role">
  <case string="admin">Panel Admin</case>
  <case string="editor">Panel Editor</case>
  <default>Invitado</default>
</match>

<!-- Clases dinámicas acumulables con <class> (modo <match> o atajo booleano) -->
<div class="card">
  <class is="active">success<else>error</else></class>
  <class is="state">
    <case number="0">online</case>
    <default>offline</default>
  </class>
</div>

<!-- Expresiones inline y acceso $['clave'] en {{ ... }} -->
<p class="{{ active ? 'ok' : 'warn' }}">Autor: {{ author ?? fallback ?? "Anónimo" }}</p>
<span if="$['user-sessions'] < $['user-max-sessions']">Disponible</span>
```

### 7. Estilos Scoped Encapsulados (`<style scoped>` y archivos `.css` hermanos)
```html
<!-- components/card.html -->
<article class="card">
  <style scoped>
    /* ✅ CORRECTO: usa "&" (o ":host") para el elemento raíz y sus estados */
    & {
      background: var(--color-surface);
      padding: 1rem;
    }
    &:hover {
      border-color: var(--color-accent);
    }
    &:hover .card-media img {
      transform: scale(1.03);
    }
    /* ✅ Selectores sin "&" aplican a elementos descendientes dentro de la raíz */
    h3 {
      color: var(--color-accent);
    }
    /* ❌ INCORRECTO: ".card { ... }" se compila como ".bs-xxxx .card" y NO aplica a la raíz */
  </style>
  <h3>{{ title }}</h3>
</article>
```

**CSS Hermano Co-ubicado (`.html` + `.css`):**
- Funciona tanto en **`components/`** (ej. `card.html` + `card.css`) como en **`pages/`** (ej. `index.html` + `index.css` o `[slug].html` + `[slug].css`).
- **Páginas con `<layout>`:** el CSS hermano y `<style scoped>` al nivel de `<layout>` se vinculan al contenedor padre del `<slot>` del layout (normalmente `<main>`).
- **Páginas independientes (`<!doctype html>`):** el prólogo `<!doctype html>` se omite automáticamente y el ámbito se aplica al elemento raíz `<html>`.
- **Orden de cascada y proximidad en el DOM:** las reglas scoped se emiten ordenadas de contenedores más externos a más internos (un `<style scoped>` en un elemento hijo/más profundo gana sobre uno de un ancestro externo aunque el externo aparezca al final del HTML). A igual profundidad, se respeta el orden del documento (el `.css` hermano se emite antes que `<style scoped>` inline, por lo que el bloque inline tiene mayor prioridad).

---

## 📊 Catálogo de Loaders de Datos (`.data.ts`)

### Loader Co-ubicado para Página Estática (`pages/index.data.ts`)
Se ejecuta tanto en `buntic dev` (con recarga en vivo al editar) como en `buntic build`:
```ts
export default async function({ data, env }) {
  const products = data.products || [];
  return {
    props: {
      featured: products.filter((p: any) => p.featured),
    },
    seo: {
      title: "Inicio | Mi Catálogo",
      description: "Productos destacados",
    },
  };
}
```
En `pages/index.html`, consume `<each in="props.featured">`.

### Loader Dinámico Estándar (`pages/blog/[slug].data.ts`)
```ts
import { Database } from "bun:sqlite";

export default async function({ data, env, paginate }) {
  const db = new Database("blog.db");
  const posts = db.query("SELECT * FROM articulos").all();
  db.close();

  return posts.map((post) => ({
    params: { slug: post.slug },
    props: { post },
    seo: {
      title: post.title,
      description: post.summary,
      image: { key: post.coverKey } // Social Card 1200x630 desde storage
    },
    feed: {
      title: post.title,
      description: post.summary,
      date: post.created_at,
      author: post.author
    }
  }));
}
```
> Para PostgreSQL o Redis en `data/*.ts` o `pages/**/*.data.ts`, usa los clientes nativos `import { SQL, RedisClient } from "bun";`.

### Paginación Automática con `paginate()` (`pages/articulos/[page].data.ts`)
```ts
export default async function({ paginate }) {
  const items = await obtenerColeccion();

  // Genera automáticamente URLs /articulos (página 1) y /articulos/2, /articulos/3...
  return paginate(items, {
    pageSize: 10,
    props: { seccion: "Artículos" }
  });
}
```
En `[page].html`, consume `props.page`: `<each in="props.page.data">`, `{{ props.page.currentPage }}`, `{{ props.page.lastPage }}`, `{{ props.page.url.prev }}`, `{{ props.page.url.next }}` y `{{ props.seccion }}`.

---

## 🗄️ Storage Loaders Remotos (`storage/`)

### Opción A: OCI Registry / ORAS (`storage/oci.ts`, Recomendado)
Cliente nativo sin dependencias para Docker Registry v2/v3 y OCI Distribution con soporte de tags e inmutabilidad por digest SHA-256:
```ts
import { createOrasStorage } from "buntic";

export default createOrasStorage({
  hostname: process.env.OCI_REGISTRY_HOST || "localhost:5000",
  insecure: true, // false para HTTPS en producción
  defaultTag: "latest",
});
```
En plantillas HTML puedes referenciar el tag por defecto o una versión específica:
```html
<photo key="product/1/portrait" alt="Versión actual" />
<photo key="product/1/portrait:2020" alt="Versión archivo 2020" />
```

### Opción B: S3 / Cloudflare R2 / MinIO (`storage/s3.ts`)
```ts
import { S3Client } from "bun";

const s3 = new S3Client({
  bucket: process.env.S3_BUCKET,
  endpoint: process.env.S3_ENDPOINT, // Para R2 / MinIO / local-s3
  accessKeyId: process.env.S3_ACCESS_KEY,
  secretAccessKey: process.env.S3_SECRET_KEY,
});

export default async function getAsset(key: string) {
  const file = s3.file(key);
  const stat = await s3.stat(key);
  return {
    bytes: await file.bytes(),
    etag: stat.etag,
    contentType: stat.type,
  };
}
```
Si existen múltiples loaders en `storage/`, define `defaultStorage` en `buntic.config.ts` o usa el atributo `storage="oci"` / `storage="s3"` en `<photo>`.

---

## ⚙️ Archivo de Configuración (`buntic.config.ts`)

```ts
import { defineConfig } from "buntic";

export default defineConfig({
  port: 3000,
  minify: true,
  cssStrategy: "inline", // "inline" (por defecto) o "external"
  defaultStorage: process.env.STORAGE_BACKEND || "oci",
  site: {
    url: "https://misitio.com",
    title: "Mi Proyecto",
    description: "Sitio web generado con Buntic",
  },
  seo: {
    sitemap: true, // dist/sitemap.xml
    robots: true,  // dist/robots.txt
  },
  feeds: {
    rss: true,     // dist/rss.xml
    atom: true,    // dist/atom.xml
  }
});
```

---

## 🛠️ Comandos de Terminal

| Comando | Descripción |
| :--- | :--- |
| `buntic init [dir]` | Inicializa un nuevo proyecto (`--template blank\|simple`, por defecto `blank`, sin `package.json`) |
| `buntic update [dir]` | Actualiza la skill oficial (`.agents/skills/buntic/`) y los tipos (`.buntic/types/`) en un proyecto existente (`--no-skills` para solo tipos) |
| `buntic dev [dir]` | Servidor de desarrollo en `http://localhost:3000` con live-reload |
| `buntic dev --clean-cache` | Servidor de desarrollo purgando caché previo de imágenes |
| `buntic build [dir]` | Compila todo el sitio para producción en `dist/` |
| `buntic build --clean-cache` | Compila purgando caché inmutable previo |
| `buntic clean [dir]` | Elimina `dist/` y `.buntic/cache/` |
| `bun test` | Ejecuta la suite de pruebas del proyecto |

---

## 📖 Referencias Detalladas

Para consultas profundas sobre subsistemas específicos, revisa la documentación oficial:
- 📑 [Plantillas y Sintaxis](https://github.com/jloons/buntic/blob/main/docs/templating.md)
- 🎨 [Estilos Scoped y Grafo CSS](https://github.com/jloons/buntic/blob/main/docs/scoped-css.md)
- 🧩 [Web Components y Shadow DOM](https://github.com/jloons/buntic/blob/main/docs/web-components.md)
- 🗺️ [Enrutamiento y Rutas Dinámicas](https://github.com/jloons/buntic/blob/main/docs/routing-and-pages.md)
- 📊 [Datos, Loaders y Entorno](https://github.com/jloons/buntic/blob/main/docs/data-and-loaders.md)
- 🗄️ [Motores SQL y Redis Nativos](https://github.com/jloons/buntic/blob/main/docs/databases-sql.md)
- 📑 [Paginación Automática](https://github.com/jloons/buntic/blob/main/docs/pagination.md)
- 🖼️ [Optimización de Imágenes](https://github.com/jloons/buntic/blob/main/docs/assets-and-images.md)
- 🗄️ [Storage Loaders (OCI Registry / ORAS y S3)](https://github.com/jloons/buntic/blob/main/docs/storage-loaders.md)
- 🔍 [Suite SEO y Feeds](https://github.com/jloons/buntic/blob/main/docs/seo.md)
- ⌨️ [Referencia del CLI](https://github.com/jloons/buntic/blob/main/docs/cli.md)
