import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig, type TestProjectConfiguration } from "vitest/config";

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

interface CollectionSpec {
  dir: string;
  groupName: string;
}

function discoverCollections(): CollectionSpec[] {
  const collections: CollectionSpec[] = [
    { dir: path.join(repoRoot, "packages"), groupName: "packages-node" },
    { dir: path.join(repoRoot, "extensions"), groupName: "extensions-node" },
  ];
  const providerExtsDir = path.join(repoRoot, "extensions", "providers");
  if (fs.existsSync(providerExtsDir)) {
    collections.push({ dir: providerExtsDir, groupName: "providers-node" });
  }
  return collections;
}

function discoverVitestProjects(): TestProjectConfiguration[] {
  const projects: TestProjectConfiguration[] = [];
  const defaultNodeExclude = [
    ...configDefaults.exclude,
    "**/dist/**",
    "**/dist-electron/**",
    "**/.next/**",
  ];

  for (const { dir: collectionDir, groupName } of discoverCollections()) {
    const groupedIncludes: string[] = [];

    for (const entry of fs.readdirSync(collectionDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgRoot = path.join(collectionDir, entry.name);
      const pkgJsonPath = path.join(pkgRoot, "package.json");
      if (!fs.existsSync(pkgJsonPath)) continue;

      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
        name?: string;
        scripts?: Record<string, string>;
      };
      if (!pkg.name || !pkg.scripts?.test?.includes("vitest")) continue;

      const configPath = path.join(pkgRoot, "vitest.config.ts");
      if (fs.existsSync(configPath)) {
        projects.push(configPath);
      } else {
        const relDir = path.relative(repoRoot, pkgRoot).split(path.sep).join("/");
        groupedIncludes.push(`${relDir}/**/*.{test,spec}.?(c|m)[jt]s?(x)`);
      }
    }

    if (groupedIncludes.length > 0) {
      groupedIncludes.sort();
      projects.push({
        root: repoRoot,
        test: {
          name: groupName,
          environment: "node",
          include: groupedIncludes,
          exclude: defaultNodeExclude,
        },
      });
    }
  }

  projects.push(path.join(repoRoot, "apps", "web", "vitest.config.ts"));
  projects.push(path.join(repoRoot, "apps", "desktop", "vitest.native.config.ts"));
  return projects;
}

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: discoverVitestProjects(),
  },
});
