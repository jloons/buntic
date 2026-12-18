import { parseHtmlAst, serializeHtmlAst, getAttr, type TemplateNode } from "../template/html-ast.ts";

export interface MarkdownHeading {
  level: number;
  id: string;
  text: string;
}

export interface MarkdownOptions {
  /** Enable GFM tables (default: true) */
  tables?: boolean;
  /** Enable GFM strikethrough (default: true) */
  strikethrough?: boolean;
  /** Enable GFM tasklists (default: true) */
  tasklists?: boolean;
  /** Enable autolinks (default: true) */
  autolinks?: boolean;
  /** Enable LaTeX math `$...$` (default: false) */
  latexMath?: boolean;
  /** Source file path for resolving relative <photo> images */
  filePath?: string;
  /** Convert relative `./` / `../` markdown images to `<photo>` tags (default: true) */
  photoForRelativeImages?: boolean;
}

export interface MarkdownResult<TData extends Record<string, unknown> = Record<string, unknown>> {
  data: TData;
  body: string;
  html: string;
  headings: MarkdownHeading[];
  excerpt: string;
  wordCount: number;
  readingTime: number;
}

/**
 * Splits leading `--- ... ---` YAML frontmatter from a Markdown document
 * and parses it using Bun's native `Bun.YAML.parse`.
 */
export function parseFrontmatter<TData extends Record<string, unknown> = Record<string, unknown>>(
  raw: string
): { data: TData; body: string } {
  const normalized = raw.replace(/^\uFEFF/, "");
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    const emptyMatch = normalized.match(/^---\r?\n---(?:\r?\n|$)/);
    if (emptyMatch) {
      return { data: {} as TData, body: normalized.slice(emptyMatch[0].length) };
    }
    return { data: {} as TData, body: normalized };
  }

  const yamlSource = match[1];
  const body = normalized.slice(match[0].length);
  const parsed = Bun.YAML.parse(yamlSource);

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return { data: parsed as TData, body };
  }
  return { data: {} as TData, body };
}

export function slugifyHeading(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function rewriteRelativeImagesToPhoto(html: string): string {
  const ast = parseHtmlAst(html);
  let modified = false;

  const transform = (nodes: TemplateNode[]): TemplateNode[] =>
    nodes.map((node) => {
      if (node.type !== "element") return node;
      if (node.tagLower === "img") {
        const src = getAttr(node, "src");
        if (src && (src.startsWith("./") || src.startsWith("../"))) {
          modified = true;
          return {
            ...node,
            tag: "photo",
            tagLower: "photo",
            selfClosing: true,
            isVoid: false,
          };
        }
      }
      if (node.children.length > 0) {
        node.children = transform(node.children);
      }
      return node;
    });

  const transformed = transform(ast);
  return modified ? serializeHtmlAst(transformed) : html;
}

function extractPlainExcerpt(body: string, frontmatter: Record<string, unknown>): string {
  if (typeof frontmatter.excerpt === "string" && frontmatter.excerpt.trim()) {
    return frontmatter.excerpt.trim();
  }
  if (typeof frontmatter.description === "string" && frontmatter.description.trim()) {
    return frontmatter.description.trim();
  }

  const paragraphs = body
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.trim())
    .filter(
      (block) =>
        block.length > 0 &&
        !block.startsWith("#") &&
        !block.startsWith("```") &&
        !block.startsWith(">") &&
        !block.startsWith("- ") &&
        !block.startsWith("* ") &&
        !block.startsWith("|")
    );

  if (paragraphs.length === 0) return "";

  const plain = paragraphs[0]
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (plain.length <= 180) return plain;
  return plain.slice(0, 177).trimEnd() + "...";
}

/**
 * Parses a Markdown + YAML frontmatter document using Bun's native
 * `Bun.YAML` and `Bun.markdown` APIs (zero external dependencies).
 */
export function parseMarkdown<TData extends Record<string, unknown> = Record<string, unknown>>(
  raw: string,
  options: MarkdownOptions = {}
): MarkdownResult<TData> {
  const { data, body } = parseFrontmatter<TData>(raw);

  const headings: MarkdownHeading[] = [];
  const usedIds = new Map<string, number>();

  const mdOptions = {
    tables: options.tables ?? true,
    strikethrough: options.strikethrough ?? true,
    tasklists: options.tasklists ?? true,
    autolinks: options.autolinks ?? true,
    latexMath: options.latexMath ?? false,
    headings: { ids: true },
  };

  // Extract headings with accent-normalized slug IDs
  Bun.markdown.render(
    body,
    {
      heading: (children, meta) => {
        const plainText = children.replace(/<[^>]+>/g, "").trim();
        let baseId = slugifyHeading(plainText) || "section";
        const count = usedIds.get(baseId) ?? 0;
        usedIds.set(baseId, count + 1);
        const finalId = count === 0 ? baseId : `${baseId}-${count}`;
        headings.push({
          level: meta.level,
          id: finalId,
          text: plainText,
        });
        return "";
      },
    },
    mdOptions
  );

  let html = Bun.markdown.html(body, mdOptions);

  // Align generated <hN id="..."> attributes with normalized heading IDs
  if (headings.length > 0) {
    let idx = 0;
    html = html.replace(/<h([1-6])(?:\s+id="[^"]*")?>/g, (full, lvl) => {
      const h = headings[idx];
      if (h && String(h.level) === lvl) {
        idx++;
        return `<h${lvl} id="${h.id}">`;
      }
      return full;
    });
  }

  if (options.photoForRelativeImages !== false) {
    html = rewriteRelativeImagesToPhoto(html);
  }

  const words = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#*_`>\-\[\]()!|]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const wordCount = words.length;
  const readingTime = Math.max(1, Math.round(wordCount / 220));
  const excerpt = extractPlainExcerpt(body, data);

  return {
    data,
    body,
    html,
    headings,
    excerpt,
    wordCount,
    readingTime,
  };
}
