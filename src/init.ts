import { existsSync, mkdirSync, readdirSync, cpSync, rmSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { findProjectRoot } from "./config.ts";
import { getPackageRoot, syncProjectTypes } from "./runtime.ts";

export const AVAILABLE_TEMPLATES = ["blank", "simple"] as const;
export type TemplateName = (typeof AVAILABLE_TEMPLATES)[number];

export interface InitProjectOptions {
  targetDir?: string;
  template?: string;
  includeSkills?: boolean;
  force?: boolean;
}

export interface InitProjectResult {
  targetDir: string;
  template: TemplateName;
  skillsDir: string | null;
  filesCopied: number;
}

export interface UpdateProjectOptions {
  targetDir?: string;
  includeSkills?: boolean;
}

export interface UpdateProjectResult {
  targetDir: string;
  skillsDir: string | null;
  typesDir: string;
  filesCopied: number;
  version: string;
}

function copyTemplateDirectory(srcDir: string, destDir: string): number {
  let count = 0;
  mkdirSync(destDir, { recursive: true });

  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === "package.json") {
      continue;
    }
    const srcPath = join(srcDir, entry.name);
    const targetName = entry.name === "_gitignore" ? ".gitignore" : entry.name;
    const destPath = join(destDir, targetName);

    if (entry.isDirectory()) {
      count += copyTemplateDirectory(srcPath, destPath);
    } else if (entry.isFile()) {
      cpSync(srcPath, destPath);
      count++;
    }
  }

  return count;
}

function readInstalledVersion(pkgRoot: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function initProject(options: InitProjectOptions = {}): InitProjectResult {
  const templateName = (options.template || "blank") as TemplateName;
  if (!AVAILABLE_TEMPLATES.includes(templateName)) {
    throw new Error(
      `[Buntic] Unknown template "${options.template}". Available templates: ${AVAILABLE_TEMPLATES.join(", ")}.`
    );
  }

  const targetDir = resolve(process.cwd(), options.targetDir || ".");
  const includeSkills = options.includeSkills ?? true;
  const force = options.force ?? false;

  const pkgRoot = getPackageRoot();
  const templateDir = join(pkgRoot, "templates", templateName);
  if (!existsSync(templateDir)) {
    throw new Error(`[Buntic] Template directory not found: "${templateDir}"`);
  }

  if (existsSync(targetDir) && !force) {
    const existingEntries = readdirSync(targetDir).filter(
      (name) => name !== ".git" && name !== ".DS_Store"
    );
    if (existingEntries.length > 0) {
      throw new Error(
        `[Buntic] Target directory "${targetDir}" is not empty.\n` +
          `  Pass a new directory name (e.g. "buntic init my-site") or use --force to initialize anyway.`
      );
    }
  }

  mkdirSync(targetDir, { recursive: true });
  let filesCopied = copyTemplateDirectory(templateDir, targetDir);

  let skillsDir: string | null = null;
  if (includeSkills) {
    const srcSkillsDir = join(pkgRoot, "templates", "skills", "buntic");
    if (existsSync(srcSkillsDir)) {
      skillsDir = join(targetDir, ".agents", "skills", "buntic");
      filesCopied += copyTemplateDirectory(srcSkillsDir, skillsDir);
    }
  }

  syncProjectTypes(targetDir);

  return {
    targetDir,
    template: templateName,
    skillsDir,
    filesCopied,
  };
}

/**
 * Updates Buntic-managed project artifacts in an existing Buntic project:
 * - Refreshes the official agent skill in `.agents/skills/buntic/` (without touching
 *   other custom skills in `.agents/skills/`) unless `includeSkills` is `false`.
 * - Synchronizes ambient TypeScript definitions in `.buntic/types/`.
 */
export function updateProject(options: UpdateProjectOptions = {}): UpdateProjectResult {
  const projectRoot = findProjectRoot(options.targetDir);
  const includeSkills = options.includeSkills ?? true;
  const pkgRoot = getPackageRoot();
  const version = readInstalledVersion(pkgRoot);

  let skillsDir: string | null = null;
  let filesCopied = 0;

  if (includeSkills) {
    const srcSkillsDir = join(pkgRoot, "templates", "skills", "buntic");
    if (!existsSync(srcSkillsDir)) {
      throw new Error(`[Buntic] Bundled skills directory not found: "${srcSkillsDir}"`);
    }

    skillsDir = join(projectRoot, ".agents", "skills", "buntic");
    if (existsSync(skillsDir)) {
      rmSync(skillsDir, { recursive: true, force: true });
    }
    filesCopied = copyTemplateDirectory(srcSkillsDir, skillsDir);
  }

  syncProjectTypes(projectRoot);
  const typesDir = join(projectRoot, ".buntic", "types");

  return {
    targetDir: projectRoot,
    skillsDir,
    typesDir,
    filesCopied,
    version,
  };
}
