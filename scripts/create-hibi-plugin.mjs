#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
  generatePluginScaffold,
  normalizeScaffoldHooks,
  sanitizePluginId,
} from "../src/lib/plugins/pluginScaffolder.ts";

const VALID_CATEGORIES = new Set([
  "translation",
  "formatting",
  "language",
  "productivity",
  "developer",
  "accessibility",
]);

const VALID_HOOKS = new Set([
  "transform",
  "preprocess",
  "postprocess",
  "command",
  "tts",
  "ocr",
]);

function printUsage() {
  console.log(`Hibi Plugin Scaffolder CLI (API v1.2.0)

Usage:
  bun run plugin:new -- [options]

Options:
  --id <reverse.id>       Unique plugin ID (e.g. community.my-plugin)
  --name <name>           Display name of the plugin
  --description <text>    Short description (>= 8 characters)
  --author <name>         Author name
  --github <handle>       Optional GitHub username
  --category <cat>        translation | formatting | language | productivity | developer | accessibility
  --hooks <list>          Comma-separated hooks: transform,preprocess,postprocess,command,tts,ocr
  --lang <ts|js>          Starter project language (default: ts)
  --command-title <t>     Command Palette title (when --hooks includes command)
  --storage               Include storage.local permission
  --toast                 Include ui.toast permission (default: enabled; use --no-toast to disable)
  --clipboard             Include clipboard.write permission
  --out <directory>       Output directory (default: ./<folder-name>)
  --force                 Allow writing into an existing directory
  -h, --help              Show this help message
`);
}

function parseCliArgs(argv) {
  const opts = {
    ...DEFAULT_PLUGIN_SCAFFOLD_OPTIONS,
    outDir: "",
    force: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      continue;
    }
    if (arg === "--storage") {
      opts.includeStorage = true;
      continue;
    }
    if (arg === "--toast") {
      opts.includeToast = true;
      continue;
    }
    if (arg === "--no-toast") {
      opts.includeToast = false;
      continue;
    }
    if (arg === "--clipboard") {
      opts.includeClipboard = true;
      continue;
    }
    if (arg === "--force") {
      opts.force = true;
      continue;
    }

    const next = argv[i + 1];
    if (typeof next !== "string" || next.startsWith("--")) {
      throw new Error(`Missing value for option ${arg}.`);
    }

    switch (arg) {
      case "--id":
        opts.id = sanitizePluginId(next);
        i += 1;
        break;
      case "--name":
        opts.name = next;
        i += 1;
        break;
      case "--description":
        opts.description = next;
        i += 1;
        break;
      case "--author":
        opts.authorName = next;
        i += 1;
        break;
      case "--github":
        opts.authorGithub = next;
        i += 1;
        break;
      case "--category":
        if (!VALID_CATEGORIES.has(next)) {
          throw new Error(`Invalid category: "${next}".`);
        }
        opts.category = next;
        i += 1;
        break;
      case "--hooks": {
        const parsedHooks = next
          .split(",")
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean);
        const invalid = parsedHooks.filter((h) => !VALID_HOOKS.has(h));
        if (invalid.length > 0) {
          throw new Error(`Invalid hook(s): ${invalid.join(", ")}.`);
        }
        opts.hooks = normalizeScaffoldHooks(parsedHooks);
        i += 1;
        break;
      }
      case "--lang":
        if (next === "ts" || next === "typescript") {
          opts.language = "typescript";
        } else if (next === "js" || next === "javascript") {
          opts.language = "javascript";
        } else {
          throw new Error(`Invalid language: "${next}". Use ts or js.`);
        }
        i += 1;
        break;
      case "--command-title":
        opts.commandTitle = next;
        i += 1;
        break;
      case "--out":
        opts.outDir = next;
        i += 1;
        break;
      default:
        throw new Error(`Unknown option: ${arg}. Use --help to view available options.`);
    }
  }

  return opts;
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.help) {
    printUsage();
    return;
  }

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const sdkPath = path.resolve(__dirname, "../src/lib/plugins/sdk/hibi-plugin-sdk.d.ts");
  const sdkTypesSource = await fs.readFile(sdkPath, "utf8");

  const project = await generatePluginScaffold(parsed, sdkTypesSource);
  const targetDir = path.resolve(
    process.cwd(),
    parsed.outDir ? parsed.outDir : project.folderName
  );

  if (!parsed.force) {
    try {
      const existing = await fs.readdir(targetDir);
      if (existing.length > 0) {
        throw new Error(
          `Target directory already exists and is not empty: ${targetDir}. Use --force to overwrite.`
        );
      }
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
        // Directory does not exist yet
      } else {
        throw err;
      }
    }
  }

  await fs.mkdir(targetDir, { recursive: true });
  const resolvedRoot = path.resolve(targetDir);

  for (const file of project.files) {
    const destPath = path.resolve(resolvedRoot, file.path);
    if (!destPath.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Invalid path outside target directory: ${file.path}`);
    }
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, file.content, "utf8");
  }

  console.log(`✓ Hibi plugin project created at: ${resolvedRoot}`);
  console.log(`  ID:          ${project.pluginId}`);
  console.log(`  Hooks:       ${project.manifest.contributes?.hooks?.join(", ") ?? "transform"}`);
  console.log(`  Permissions: ${project.manifest.permissions.join(", ")}`);
  console.log(`  Files:       ${project.files.length} generated`);
  console.log(`\nNext steps:`);
  console.log(`  cd ${path.relative(process.cwd(), resolvedRoot) || "."}`);
  console.log(`  npm test`);
}

main().catch((err) => {
  console.error(`✗ Failed to generate plugin: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
