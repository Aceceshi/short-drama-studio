// 生产验证运行器：把验证脚本连同真实源码打成单文件后执行，跑完清理产物。
// 用于 scripts/verify-drama-prod.ts（服务端隔离样本校验）。不触达真实渠道与线上数据。
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, "..");
const entry = resolve(here, process.argv[2] ?? "verify-drama-prod.ts");
const bundle = entry.replace(/\.ts$/, ".bundle.mjs");
const exe = resolve(app, "node_modules/.pnpm/@esbuild+win32-x64@0.28.2/node_modules/@esbuild/win32-x64/esbuild.exe");

const built = spawnSync(exe, [
    entry,
    "--bundle", "--platform=node", "--format=esm", "--target=node22",
    "--log-level=warning", `--outfile=${bundle}`,
    `--alias:@workbench=${resolve(app, "packages/workbench/src")}`,
    `--alias:@infinite-canvas/shared=${resolve(app, "packages/shared/src")}`,
    `--alias:@infinite-canvas/plugin-sdk=${resolve(app, "packages/plugin-sdk/src")}`,
    `--alias:@infinite-canvas/model-runtime=${resolve(app, "packages/model-runtime/src")}`,
    "--external:react", "--external:react-dom", "--external:react-router-dom",
], { stdio: "inherit" });
if (built.status !== 0) process.exit(built.status ?? 1);

const run = spawnSync(process.execPath, [bundle], { stdio: "inherit", cwd: here });
if (existsSync(bundle)) rmSync(bundle);
process.exit(run.status ?? 1);
