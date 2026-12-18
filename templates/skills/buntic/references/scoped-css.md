# 🎨 Estilos Scoped y Grafo de Dependencias CSS

Buntic cuenta con un procesador de CSS nativo que proporciona **estilos encapsulados (*Scoped CSS*)**, deduplicación automática y resolución de grafos de dependencias `@import`, sin requerir preprocesadores externos como PostCSS o Sass.

---

## 🔒 1. Bloques `<style scoped>`

Puedes colocar un bloque `<style scoped>` dentro de cualquier elemento contenedor o componente HTML:

```html
<!-- components/card.html -->
<div class="card">
  <style scoped>
    /* "&" y ":host" hacen referencia al contenedor padre (.card) */
    & {
      background: #1e293b;
      padding: 1.5rem;
      border-radius: 8px;
    }

    h3 {
      color: #38bdf8;
      margin-top: 0;
    }

    /* Reglas @media anidadas manteniendo el alcance */
    @media (max-width: 640px) {
      & {
        padding: 1rem;
      }
    }
  </style>

  <h3>{{ title }}</h3>
  <p>{{ description }}</p>
</div>
```

### ¿Cómo lo transforma Buntic?
1. Genera una clase hash determinista con prefijo `bs-` (ej. `bs-a8f3b1`).
2. Agrega automáticamente esta clase al elemento contenedor padre: `<div class="card bs-a8f3b1">`.
3. Transforma los selectores para encapsular el estilo:
   ```css
   .bs-a8f3b1 { background: #1e293b; ... }
   .bs-a8f3b1 h3 { color: #38bdf8; ... }
   ```
4. **Deduplicación en Bucles `<each>`:** Si el componente se repite 500 veces dentro de un bucle `<each>`, el bloque de estilos compilado solo se emite **una sola vez**, evitando inflar el HTML.
5. **Prioridad por Proximidad / Profundidad en el DOM:** Las reglas scoped se emiten ordenadas de contenedores más externos a más internos (manteniendo el orden del documento en empates). Así, un `<style scoped>` más cercano al elemento (por ejemplo dentro de `<nav>`) siempre sobrescribe a uno de un ancestro más externo (como `<main>`), incluso si el bloque general de la página se escribió al final del archivo.
6. **Compatibilidad con etiquetas autocerradas y DSD:** El analizador de etiquetas ignora correctamente etiquetas autocerradas (como `<photo ... />`, `<path ... />`) y bloques `<script>` / `<style>` previos (incluyendo los de Declarative Shadow DOM) al determinar el contenedor padre de `<style scoped>`.

### Regla clave de selectores: `&` vs descendientes

En un bloque `<style scoped>` o archivo `.css` hermano, la clase generada (`bs-...`) se añade **directamente sobre el elemento raíz** (o el contenedor padre del `<style scoped>`). Por ello:

| Lo que escribes | CSS compilado | ¿A quién aplica? |
| :--- | :--- | :--- |
| `& { ... }` o `:host { ... }` | `.bs-a8f3b1 { ... }` | **Al elemento raíz mismo** |
| `&:hover { ... }` / `&.active { ... }` | `.bs-a8f3b1:hover` / `.bs-a8f3b1.active` | **Estados o clases sobre el elemento raíz** |
| `&:hover .card-media img { ... }` | `.bs-a8f3b1:hover .card-media img` | **Hijo cuando el elemento raíz está en `:hover`** |
| `> p { ... }` | `.bs-a8f3b1 > p` | **Hijos directos del elemento raíz** |
| `.titulo { ... }` / `h3 { ... }` | `.bs-a8f3b1 .titulo` / `.bs-a8f3b1 h3` | **Solo elementos descendientes dentro de la raíz** |

> [!IMPORTANT]
> **No uses la clase o etiqueta del propio elemento raíz sin `&`.**
> Si el elemento raíz es `<article class="card">` y escribes `.card { ... }` o `.card:hover .card-media img { ... }`, Buntic lo compilará como `.bs-a8f3b1 .card ...` (buscando `.card` **dentro** de sí mismo, fuera de su alcance) y la regla **no aplicará**. Usa siempre `& { ... }`, `&:hover { ... }` o `&:hover .card-media img { ... }`.

---

## 📂 2. Archivos CSS Hermanos Co-ubicados (`.html` / `.svg` + `.css`)

Si prefieres separar tu HTML o SVG de tu CSS sin escribir `<style scoped>` manualmente, puedes colocar un archivo `.css` hermano con el mismo nombre base junto a **cualquier componente, página o SVG**:

```text
src/
├── icons/
│   ├── star.svg
│   └── star.css             # Se aplica automáticamente como scoped a la raíz <svg>
├── components/
│   ├── product-card.html
│   └── product-card.css     # Se aplica automáticamente como scoped a la raíz del componente
└── pages/
    ├── index.html
    ├── index.css            # Se aplica automáticamente a la página (contenedor del <slot> del layout)
    └── products/
        ├── [slug].html
        └── [slug].css       # También funciona con rutas dinámicas
```

### Regla del Elemento Raíz Único:
* **Componentes (`components/*.html`):** Todo componente HTML debe tener un único elemento contenedor raíz (ej. `<article class="card">...</article>`). Buntic valida esta regla automáticamente, adjunta el CSS hermano como scoped a ese contenedor y fusiona clases/atributos (`class`, `style`, `id`, `role`, `data-*`, `aria-*`) pasados en `<component>`.
* **Iconos SVG (`icons/*.svg`):** El elemento raíz único `<svg>` recibe automáticamente el ámbito, las reglas scoped y los atributos pasados.
* **Uso en Web Components con DSD:** Si un componente HTML o SVG con estilos scoped se utiliza dentro del template de un Web Component (ej. `tag-badge.html`), sus estilos compilados se inyectan dentro de `<template shadowrootmode="open">`, garantizando aislamiento sin fugas al `<head>`. Además, si colocas `<style scoped>` directamente bajo `<template>` (explícito o implícito) en un Web Component, `&` se compila automáticamente a `:host` (`&.active` → `:host(.active)`, `&:hover` → `:host(:hover)`).
* **Páginas con `<layout>` (`pages/*.html`):** `<layout src="...">...</layout>` actúa como raíz única; el CSS hermano (así como un `<style scoped>` en el primer nivel de `<layout>`) se inyecta en el `<slot>` por defecto y se vincula automáticamente al contenedor padre del layout (por ejemplo `<main class="bs-...">`).
* **Páginas independientes con `<!doctype html>`:** Buntic omite el prólogo `<!doctype html>` y los comentarios HTML, detectando `<html>` como elemento raíz único y aplicando la clase `bs-...` a `<html>`.
* **Múltiples Raíces (Fragmentos):** En **componentes** (`.html`, `.svg` o Web Component con `<template>` explícito), tener 0 o más de 1 elemento raíz lanza un **`BunticTemplateError`** con archivo y línea exacta. En **páginas** independientes con archivo `.css` hermano y múltiples raíces, Buntic emite una advertencia preventiva `⚠ [Buntic Warning]` sin aplicar el CSS hermano.
* **Orden de cascada:** Si un mismo archivo tiene un `.css` hermano **y** un bloque `<style scoped>` inline, el CSS hermano se inserta primero y el bloque inline después, permitiendo que `<style scoped>` sobrescriba reglas del archivo hermano.

---

## 🌲 3. Grafo de Dependencias CSS y Resolución de `@import`

Buntic analiza todas las hojas de estilo del proyecto para construir un **Grafo Dirigido Acíclico (DAG)** de dependencias:

* **Aplanamiento Recursivo:** Los `@import` locales (ej. `@import "./variables.css";`) se combinan recursivamente en el orden de cascada correcto.
* **Detección de Ciclos:** Si el archivo A importa B y B importa A, Buntic detecta el ciclo y detiene la recursión con seguridad sin bloquear el build.
* **Imports Externos:** Declaraciones como `@import url("https://fonts.googleapis.com/...");` se preservan intactas en la cabecera.

---

## ⚙️ 4. Estrategias de Emisión (`cssStrategy`)

Configura la estrategia de entrega de CSS en `buntic.config.ts`:

```ts
import { defineConfig } from "buntic";

export default defineConfig({
  // "inline" (por defecto) o "external"
  cssStrategy: "inline",
});
```

### Comparativa de Estrategias:
* **`inline` (Recomendada para sitios estáticos de alto rendimiento):**
  - Los estilos de la página y sus componentes scoped se inyectan directamente dentro de etiquetas `<style>` en el `<head>`.
  - **Ventaja:** Cero peticiones HTTP adicionales y **cero parpadeo de contenido no estilizado (FOUC)**.
* **`external`:**
  - Extrae y empaqueta las hojas de estilo en archivos `.css` en la carpeta `dist/` enlazados mediante etiquetas `<link rel="stylesheet">`.
