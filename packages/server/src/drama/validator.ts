import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { DramaGateError } from "./gates.js";
import { resolveSafeProjectPath } from "./workspace.js";
import type { DramaTier, ValidationKind, ValidationRunSummary } from "./types.js";

const execFileAsync = promisify(execFile);

export interface RunValidationOptions {
    kind: ValidationKind;
    targetPath?: string;
    tier?: DramaTier;
    track?: "J" | "S";
    maxShotDuration?: number;
}

async function fileExists(target: string): Promise<boolean> {
    try {
        await access(target);
        return true;
    } catch {
        return false;
    }
}

export async function resolveValidatorScriptsDir(): Promise<string> {
    if (process.env.SHORT_DRAMA_SCRIPTS_DIR) {
        return path.resolve(process.env.SHORT_DRAMA_SCRIPTS_DIR);
    }
    const cwd = process.cwd();
    const candidates = [
        path.resolve(cwd, "vendor", "workflow-v22", "scripts"),
        path.resolve(cwd, "..", "vendor", "workflow-v22", "scripts"),
        path.resolve(cwd, "..", "..", "vendor", "workflow-v22", "scripts"),
        path.resolve(cwd, "..", "..", "..", "vendor", "workflow-v22", "scripts"),
    ];
    for (const candidate of candidates) {
        if (await fileExists(path.join(candidate, "check_g4_v22.py"))) {
            return candidate;
        }
    }
    throw new DramaGateError(
        "SCRIPTS_DIR_NOT_FOUND",
        "未找到 vendor/workflow-v22/scripts 校验脚本目录，请检查工作区结构或设置 SHORT_DRAMA_SCRIPTS_DIR",
        500,
    );
}

async function executePython(args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const pythonBin = process.env.SHORT_DRAMA_PYTHON || "python";
    try {
        const { stdout, stderr } = await execFileAsync(pythonBin, args, {
            windowsHide: true,
            timeout: 30_000,
            maxBuffer: 10 * 1024 * 1024,
        });
        return { exitCode: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
    } catch (error: unknown) {
        const err = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
        if (typeof err.code === "number") {
            return {
                exitCode: err.code,
                stdout: String(err.stdout ?? ""),
                stderr: String(err.stderr ?? ""),
            };
        }
        throw new DramaGateError(
            "VALIDATOR_EXEC_FAILED",
            `执行 Python 校验脚本失败: ${err.message ?? String(error)}`,
            500,
        );
    }
}

export async function runDramaValidation(
    projectDir: string,
    options: RunValidationOptions,
): Promise<ValidationRunSummary> {
    const scriptsDir = await resolveValidatorScriptsDir();
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "short-drama-val-"));
    const reportJsonPath = path.join(tempDir, "report.json");
    const now = new Date().toISOString();

    try {
        let scriptName = "";
        let targetRel = "";
        let args: string[] = [];

        if (options.kind === "g4") {
            scriptName = "check_g4_v22.py";
            targetRel = options.targetPath?.trim() || "04-剧本正文/第001-003集.md";
            const targetAbs = resolveSafeProjectPath(projectDir, targetRel);
            if (!(await fileExists(targetAbs))) {
                throw new DramaGateError("TARGET_NOT_FOUND", `待校验剧本文件不存在: ${targetRel}`, 404);
            }
            const canonAbs = path.join(projectDir, "06-Canon圣经与伏笔台账.md");
            args = [
                path.join(scriptsDir, scriptName),
                targetAbs,
                "--tier",
                options.tier ?? "1min",
                "--report-json",
                reportJsonPath,
            ];
            if (await fileExists(canonAbs)) {
                args.push("--canon", canonAbs);
            }
        } else if (options.kind === "delivery") {
            scriptName = "check_delivery.py";
            targetRel = options.targetPath?.trim() || "07-交付包";
            const targetAbs = resolveSafeProjectPath(projectDir, targetRel);
            if (!(await fileExists(targetAbs))) {
                throw new DramaGateError("TARGET_NOT_FOUND", `交付包目录不存在: ${targetRel}`, 404);
            }
            args = [path.join(scriptsDir, scriptName), "--json", targetAbs];
        } else if (options.kind === "d3") {
            scriptName = "check_d3_package.py";
            targetRel = options.targetPath?.trim() || "08-AI制作衔接";
            const targetAbs = resolveSafeProjectPath(projectDir, targetRel);
            if (!(await fileExists(targetAbs))) {
                throw new DramaGateError("TARGET_NOT_FOUND", `D3 目标目录不存在: ${targetRel}`, 404);
            }
            const track = options.track === "S" ? "S" : "J";
            args = [
                path.join(scriptsDir, scriptName),
                targetAbs,
                "--track",
                track,
                "--report-json",
                reportJsonPath,
            ];
            if (track === "J" && typeof options.maxShotDuration === "number" && Number.isFinite(options.maxShotDuration)) {
                args.push("--max-shot-duration", String(options.maxShotDuration));
            }
        } else {
            throw new DramaGateError("INVALID_VALIDATION_KIND", `不支持的校验类型: ${String(options.kind)}`, 400);
        }

        const result = await executePython(args);
        let report: unknown = null;

        if (options.kind === "delivery") {
            try {
                report = JSON.parse(result.stdout);
            } catch {
                report = { rawStdout: result.stdout };
            }
        } else if (await fileExists(reportJsonPath)) {
            try {
                report = JSON.parse(await readFile(reportJsonPath, "utf8"));
            } catch {
                report = { rawStdout: result.stdout };
            }
        }

        return {
            id: `val-${randomUUID().slice(0, 8)}`,
            kind: options.kind,
            targetPath: targetRel,
            exitCode: result.exitCode,
            passed: result.exitCode === 0,
            executedAt: now,
            command: `python ${scriptName}`,
            report,
            stdout: result.stdout.trim(),
            stderr: result.stderr.trim(),
        };
    } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
}
