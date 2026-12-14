import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// 页面由打包器注入构建期常量；测试直跑源码，用同一份取值补齐，否则读取 APP_VERSION 和 VITE_DOC_URL 的模块无法加载。
// 编译统一在这里完成并标记模块，tsx 拿到已标记的模块会跳过二次转译。
// 不能用 tsx 的降级目标：它把类字段留成裸初始化，实例字段会整段丢失（插件注册表因此空掉）。
// 也不能用 typescript 默认 ES2018 目标：它生成的展开辅助函数要 globalThis，Set 展开会得到空数组。
const { transformSync } = createRequire(import.meta.url)("../../../node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild");
const compiled = new Set<string>();
const root = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(readFileSync(root + "package.json", "utf8")).version;
const define = `const __APP_VERSION__ = ${JSON.stringify(version)};\nconst import_meta_env = {};`;

registerHooks({
    resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        return resolved.url.startsWith("file:") && compiled.has(resolved.url) ? { ...resolved, format: "module" } : resolved;
    },
    load(url, context, nextLoad) {
        if (!url.startsWith("file:") || !/\.(?:ts|tsx)$/.test(new URL(url).pathname) || !fileURLToPath(new URL(url)).startsWith(root)) {
            return nextLoad(url, context);
        }
        const file = fileURLToPath(new URL(url));
        const { code } = transformSync(readFileSync(file, "utf8"), {
            loader: file.endsWith(".tsx") ? "tsx" : "ts",
            format: "esm",
            target: "es2022",
            jsx: "automatic",
            sourcefile: file,
            define: { "import.meta.env": "import_meta_env" },
        });
        compiled.add(url);
        return { format: "module", source: define + code, shortCircuit: true };
    },
});
