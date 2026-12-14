import { describe, test, expect, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveConfig } from "../src/config.ts";
import { TemplateEngine } from "../src/template/engine.ts";
import { BunticTemplateError } from "../src/template/errors.ts";
import { parseHtmlAst, serializeHtmlAst } from "../src/template/html-ast.ts";
import { SeoMetadataEngine } from "../src/seo/metadata.ts";
import { PhotoProcessor } from "../src/assets/photo-tag.ts";

describe("Unified HTML Mini-AST, Nesting, Single-Root & Attribute Merging", () => {
  const tempDirs: string[] = [];

  function makeProject(): string {
    const dir = mkdtempSync(join(tmpdir(), "buntic-ast-test-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "src/pages"), { recursive: true });
    mkdirSync(join(dir, "src/layouts"), { recursive: true });
    mkdirSync(join(dir, "src/components"), { recursive: true });
    mkdirSync(join(dir, "src/icons"), { recursive: true });
    mkdirSync(join(dir, "src/data"), { recursive: true });
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  test("round-trips complex HTML including comments, doctype, raw script/style, void tags, and '>' inside quoted attrs", () => {
    const input = `<!doctype html>
<html lang="es">
<head>
  <!-- <component src="ignored.html" /> -->
  <style>.a > .b { color: red; }</style>
  <script>if (a < b && c > d) { console.log("<div>"); }</script>
</head>
<body>
  <input type="text" placeholder="a > b" disabled>
  <photo key=product/2/portrait/>
</body>
</html>`;

    const ast = parseHtmlAst(input);
    const out = serializeHtmlAst(ast);
    expect(out).toContain("<!doctype html>");
    expect(out).toContain('<!-- <component src="ignored.html" /> -->');
    expect(out).toContain('<style>.a > .b { color: red; }</style>');
    expect(out).toContain('if (a < b && c > d) { console.log("<div>"); }');
    expect(out).toContain('placeholder="a > b"');
    expect(out).toContain("disabled");
    expect(out).toContain('key="product/2/portrait" />');
  });

  test("handles nested <component> inside <component> with <style scoped> both above and below <slot>", async () => {
    const root = makeProject();

    writeFileSync(
      join(root, "src/layouts/main.html"),
      `<!doctype html><html><head><title>Test</title></head><body><main><slot></slot></main></body></html>`
    );

    writeFileSync(
      join(root, "src/components/section.html"),
      `<section>
  <style scoped>
    & { display: block; }
  </style>
  <h2><span>{{ title }}</span></h2>
  <div class="content">
    <slot></slot>
    <style scoped>
      & { border: solid 2px lime; background-color: black; }
    </style>
  </div>
</section>`
    );

    // Case 1: <style scoped> BELOW <slot></slot> in button.html
    writeFileSync(
      join(root, "src/components/button.html"),
      `<button>
  <slot></slot>
  <style scoped>
    & { display: flex; padding: 0.2rem 1rem; }
  </style>
</button>`
    );

    const pagePath = join(root, "src/pages/worker.html");
    const pageHtml = `<layout src="../layouts/main.html">
  <div class="worker-view">
    <component src="/src/components/section.html" title="0 | Azula">
      <div class="panel">
        <div class="control">
          <component src="/src/components/button.html">Take Control</component>
        </div>
      </div>
      <div class="console">Console</div>
    </component>
  </div>
</layout>`;
    writeFileSync(pagePath, pageHtml);

    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);
    const rendered = await engine.renderPage(pageHtml, pagePath);

    // <main> must NOT receive button styles
    expect(rendered).toContain("<main>");
    expect(rendered).not.toMatch(/<main class="bs-/);

    // <div class="content"> MUST receive section's .content scope class
    const contentMatch = rendered.match(/<div class="content (bs-[a-z0-9]+)">/);
    expect(contentMatch).not.toBeNull();

    // <button> MUST receive ONLY button's own scope class (not section's .content class)
    const buttonMatch = rendered.match(/<button class="(bs-[a-z0-9]+)">/);
    expect(buttonMatch).not.toBeNull();
    expect(buttonMatch![1]).not.toBe(contentMatch![1]);

    // DOM nesting stays completely intact: </button> closes before .console and </section>
    const btnCloseIdx = rendered.indexOf("</button>");
    const consoleIdx = rendered.indexOf('<div class="console">');
    const sectionCloseIdx = rendered.indexOf("</section>");
    expect(btnCloseIdx).toBeGreaterThan(-1);
    expect(btnCloseIdx).toBeLessThan(consoleIdx);
    expect(consoleIdx).toBeLessThan(sectionCloseIdx);

    // Verify CSS rules match their respective classes
    expect(rendered).toContain(`.${contentMatch![1]} {\nborder: solid 2px lime; background-color: black;\n}`);
    expect(rendered).toContain(`.${buttonMatch![1]} {\ndisplay: flex; padding: 0.2rem 1rem;\n}`);
  });

  test("handles nested same-tag elements with conditional if='...' and named slot='...'", async () => {
    const root = makeProject();

    writeFileSync(
      join(root, "src/layouts/main.html"),
      `<html><body><aside><slot name="sidebar"></slot></aside><main><slot></slot></main></body></html>`
    );

    const pagePath = join(root, "src/pages/index.html");
    const pageHtml = `<layout src="../layouts/main.html">
  <div slot="sidebar">
    <div class="card"><span>Nested Card</span></div>
  </div>
  <div if="showBox" class="outer">
    <div class="inner">Kept Inner</div>
  </div>
  <div if="hideBox" class="removed-outer">
    <div class="removed-inner">Must Disappear</div>
  </div>
</layout>`;

    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);
    const rendered = await engine.renderPage(pageHtml, pagePath, {
      showBox: true,
      hideBox: false,
    });

    // Named slot captured the entire nested <div> cleanly without leaking into <main>
    expect(rendered).toContain('<aside><div class="card"><span>Nested Card</span></div></aside>');
    expect(rendered).not.toMatch(/<main>[\s\S]*Nested Card[\s\S]*<\/main>/);

    // Conditional if="..." balanced across nested <div>
    expect(rendered).toContain('<div class="outer">');
    expect(rendered).toContain('<div class="inner">Kept Inner</div>');
    expect(rendered).not.toContain("removed-outer");
    expect(rendered).not.toContain("Must Disappear");
  });

  test("ignores directives and tags inside HTML comments and handles '>' in <seo> / <photo> attributes", async () => {
    const root = makeProject();
    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);

    const pageHtml = `<div>
  <!-- <component src="non-existent.html" /> -->
  <!-- <each src="missing.json">x</each> -->
  <p>Visible</p>
</div>`;
    const rendered = await engine.renderPage(pageHtml, join(root, "src/pages/index.html"));
    expect(rendered).toContain("<p>Visible</p>");
    expect(rendered).toContain('<!-- <component src="non-existent.html" /> -->');

    // <seo> inside comment is ignored; real <seo> with '>' in title is parsed properly
    const seoEngine = new SeoMetadataEngine(config);
    const seoInput = `<html><head></head><body>
  <!-- <seo title="Commented Out" /> -->
  <seo title="Docs > Getting Started" description="A > B" />
  <h1>Hello</h1>
</body></html>`;
    const { seo, cleanHtml } = seoEngine.parseSeoTag(seoInput);
    expect(seo?.title).toBe("Docs > Getting Started");
    expect(seo?.description).toBe("A > B");
    expect(cleanHtml).toContain('<!-- <seo title="Commented Out" /> -->');
    expect(cleanHtml).not.toContain('<seo title="Docs');

    // <photo> inside comment is ignored
    const photoProc = new PhotoProcessor(config);
    const commentedPhoto = `<div><!-- <photo src="/missing.png" /> --><p>Safe</p></div>`;
    const photoOut = await photoProc.processHtml(commentedPhoto, join(root, "src/pages/index.html"));
    expect(photoOut).toBe(commentedPhoto);
  });

  test("enforces strict single root element for HTML and SVG components with BunticTemplateError", async () => {
    const root = makeProject();
    writeFileSync(join(root, "src/components/multi.html"), `<h2>One</h2>\n<p>Two</p>`);
    writeFileSync(join(root, "src/components/empty.html"), `<!-- just a comment -->`);
    writeFileSync(join(root, "src/icons/bad.svg"), `<svg></svg><svg></svg>`);

    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);

    let multiErr: unknown;
    try {
      await engine.renderPage(`<component src="/src/components/multi.html" />`, join(root, "src/pages/a.html"));
    } catch (e) {
      multiErr = e;
    }
    expect(multiErr).toBeInstanceOf(BunticTemplateError);
    expect((multiErr as BunticTemplateError).message).toContain("must have a single root element");
    expect((multiErr as BunticTemplateError).line).toBe(2);

    await expect(
      engine.renderPage(`<component src="/src/components/empty.html" />`, join(root, "src/pages/b.html"))
    ).rejects.toThrow("must have a single root element");

    await expect(
      engine.renderPage(`<component src="/src/icons/bad.svg" />`, join(root, "src/pages/c.html"))
    ).rejects.toThrow("must have a single root element");
  });

  test("merges class, style, id, role, data-*, aria-* on HTML components without leaking data props", async () => {
    const root = makeProject();

    writeFileSync(
      join(root, "src/components/btn.html"),
      `<button class="btn base" style="padding: 4px" data-kind="default">
  <span>{{ title }}</span>
  <slot></slot>
  <style scoped>
    & { cursor: pointer; }
  </style>
</button>`
    );

    // Component that explicitly interpolates {{ id }} should not have id duplicated/overwritten
    writeFileSync(
      join(root, "src/components/labeled.html"),
      `<div class="wrap"><label for="{{ id }}">{{ label }}</label></div>`
    );

    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);

    const rendered = await engine.renderPage(
      `<!doctype html><html><head></head><body>
        <component src="/src/components/btn.html" class="primary base" style="color: red" id="save-btn" role="button" data-action="save" aria-label="Save item" title="Go">Now</component>
        <component src="/src/components/labeled.html" id="email-field" label="Email" class="extra" />
      </body></html>`,
      join(root, "src/pages/index.html")
    );

    // Classes combined & deduplicated ("btn base primary bs-...")
    expect(rendered).toMatch(/<button class="btn base primary bs-[a-z0-9]+"/);
    // Inline styles concatenated
    expect(rendered).toContain('style="padding: 4px; color: red"');
    // Forwarded global HTML attributes applied
    expect(rendered).toContain('id="save-btn"');
    expect(rendered).toContain('role="button"');
    expect(rendered).toContain('data-action="save"');
    expect(rendered).toContain('aria-label="Save item"');
    // Data prop `title` interpolated in body, NOT leaked onto <button title="Go">
    expect(rendered).toContain("<span>Go</span>");
    expect(rendered).not.toContain('title="Go"');

    // `id` explicitly interpolated inside labeled.html is NOT forwarded to root <div class="wrap">
    expect(rendered).toContain('<div class="wrap extra"><label for="email-field">Email</label></div>');
  });

  test("merges <template> root attributes onto Web Component host and compiles direct <style scoped> to :host", async () => {
    const root = makeProject();

    writeFileSync(
      join(root, "src/components/action-pill.ts"),
      `class ActionPill extends HTMLElement {} customElements.define("action-pill", ActionPill);`
    );
    writeFileSync(
      join(root, "src/components/action-pill.html"),
      `<template class="pill-base" style="display: inline-flex" data-variant="solid">
  <style scoped>
    & { padding: 4px; }
    &.active { border-color: lime; }
    &:hover { opacity: 0.9; }
    span { font-weight: bold; }
  </style>
  <span class="label"><slot></slot></span>
</template>`
    );

    // Also test a Web Component with explicit <template> + illegal sibling element
    writeFileSync(
      join(root, "src/components/broken-wc.ts"),
      `class BrokenWc extends HTMLElement {} customElements.define("broken-wc", BrokenWc);`
    );
    writeFileSync(
      join(root, "src/components/broken-wc.html"),
      `<template class="ok"><p>Inside</p></template>\n<div>Outside</div>`
    );

    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);

    // Works via <component src="...ts"> alias AND via direct <action-pill> tag
    const rendered = await engine.renderPage(
      `<!doctype html><html><head></head><body>
        <component src="/src/components/action-pill.ts" class="extra pill-base" style="color: cyan">Via Alias</component>
        <action-pill class="direct" data-variant="ghost">Via Tag</action-pill>
      </body></html>`,
      join(root, "src/pages/index.html")
    );

    // Via alias: classes merged ("pill-base extra"), styles concatenated, default data-variant applied
    expect(rendered).toContain('<action-pill class="pill-base extra" style="display: inline-flex; color: cyan" data-variant="solid">');
    // Via direct tag: caller's data-variant="ghost" overrides template default "solid"
    expect(rendered).toContain('<action-pill class="pill-base direct" data-variant="ghost" style="display: inline-flex">');
    // Direct <style scoped> under <template> compiled to :host / :host(.active) / :host(:hover) inside DSD
    expect(rendered).toContain('<style data-buntic="dsd-scoped">');
    expect(rendered).toContain(":host {\npadding: 4px;\n}");
    expect(rendered).toContain(":host(.active) {\nborder-color: lime;\n}");
    expect(rendered).toContain(":host(:hover) {\nopacity: 0.9;\n}");
    expect(rendered).toContain("span {\nfont-weight: bold;\n}");
    // Light DOM slot content preserved
    expect(rendered).toContain("Via Alias");
    expect(rendered).toContain("Via Tag");

    // Explicit <template> with sibling outside throws BunticTemplateError
    await expect(
      engine.renderPage(
        `<!doctype html><html><head></head><body><broken-wc></broken-wc></body></html>`,
        join(root, "src/pages/broken.html")
      )
    ).rejects.toThrow("must have a single root element");
  });

  test("supports registering custom balanced tag handlers on TemplateEngine", async () => {
    const root = makeProject();
    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);

    engine.registerTagHandler("box", async (node) => {
      return parseHtmlAst(`<div class="box-wrap">${serializeHtmlAst(node.children)}</div>`);
    });

    const rendered = await engine.renderPage(
      `<box>outer <box>inner</box> end</box>`,
      join(root, "src/pages/index.html")
    );
    expect(rendered).toBe('<div class="box-wrap">outer <box>inner</box> end</div>');
  });

  test("supports multiple named slots (slot='...') in HTML components while preserving elements and fallbacks", async () => {
    const root = makeProject();

    writeFileSync(
      join(root, "src/components/modal.html"),
      `<dialog class="modal" id="{{ id }}">
  <div class="header"><slot name="header"><h4>{{ title }}</h4></slot></div>
  <div class="body"><slot></slot></div>
  <div class="buttons">
    <button class="cancel">Cancel</button>
    <slot name="buttons"></slot>
  </div>
</dialog>`,
      "utf8"
    );

    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);

    // 1. Named slot accumulates multiple buttons, removes slot="buttons", keeps <slot name="header"> fallback
    const rendered = await engine.renderPage(
      `<component src="modal.html" id="add-worker" title="Add Worker">
        <class is="isOpen">open-modal</class>
        <p>Form body for {{ $['worker-name'] ?? 'Guest' }}</p>
        <button slot="buttons">Save Draft</button>
        <if is="canAdd">
          <button slot="buttons" type="submit">Add</button>
        </if>
      </component>`,
      join(root, "src/pages/workers.html"),
      { isOpen: true, canAdd: true, "worker-name": "Cortex" }
    );

    expect(rendered).toContain('<dialog class="modal open-modal" id="add-worker">');
    expect(rendered).toContain('<div class="header"><h4>Add Worker</h4></div>');
    expect(rendered).toContain('<div class="body"><p>Form body for Cortex</p></div>');
    expect(rendered).toContain('<button>Save Draft</button>\n<button type="submit">Add</button>');
    expect(rendered).not.toContain('slot="buttons"');
    expect(rendered).not.toContain("open-modal</");

    // 2. Named slot fallback when no buttons passed and custom header passed
    const renderedHeaderOnly = await engine.renderPage(
      `<component src="modal.html" id="info" title="Ignored">
        <span slot="header">Custom Header</span>
        <p>Only body</p>
      </component>`,
      join(root, "src/pages/info.html"),
      {}
    );

    expect(renderedHeaderOnly).toContain('<div class="header"><span>Custom Header</span></div>');
    expect(renderedHeaderOnly).not.toContain("Ignored");
    expect(renderedHeaderOnly).toContain('<div class="body"><p>Only body</p></div>');
  });

  test("does not steal slot='...' belonging to nested Web Components inside HTML component default slot", async () => {
    const root = makeProject();

    writeFileSync(
      join(root, "src/components/panel.html"),
      `<section class="panel"><header><slot name="title"></slot></header><main><slot></slot></main></section>`,
      "utf8"
    );
    writeFileSync(
      join(root, "src/components/mini-card.ts"),
      `export class MiniCard extends HTMLElement {} customElements.define("mini-card", MiniCard);`,
      "utf8"
    );
    writeFileSync(
      join(root, "src/components/mini-card.html"),
      `<div><slot name="title">Default</slot><slot></slot></div>`,
      "utf8"
    );

    const config = await resolveConfig(root);
    const engine = new TemplateEngine(config);

    const rendered = await engine.renderPage(
      `<!doctype html><html><head></head><body>
        <component src="panel.html">
          <h2 slot="title">Panel Title</h2>
          <mini-card><span slot="title">WC Title</span><p>WC Body</p></mini-card>
        </component>
      </body></html>`,
      join(root, "src/pages/index.html")
    );

    expect(rendered).toContain("<header><h2>Panel Title</h2></header>");
    expect(rendered).toContain('<mini-card>\n<template shadowrootmode="open">');
    expect(rendered).toContain('<span slot="title">WC Title</span>');
  });
});
