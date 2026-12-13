import { scriptIndex } from "@infinite-canvas/shared/drama-script";
import { d3TrackSubDir } from "@infinite-canvas/shared/drama";
import { execFile } from "node:child_process";
import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { CANON_FILE, checkCanonContinuity } from "./canon.js";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { DramaGateError } from "./gates.js";
import { resolveSafeProjectPath } from "./workspace.js";
import type { DramaTier, ValidationKind, ValidationRunSummary } from "./types.js";

const execFileAsync = promisify(execFile);

/** Reserve at least three episodes for the final batch (BLK-09). */
export function writingBatchSize(remaining: number): number {
    return remaining <= 5 ? remaining : Math.min(5, remaining - 3);
}

/** Keep the same heading convention as the Python validator. */
export function writingEpisodes(text: string, first = 1): string[] {
    try {
        return scriptIndex(text).map(({ no, raw }, index) => {
            if (no !== first + index) throw Error();
            return raw;
        });
    } catch {
        throw new DramaGateError("EPISODE_ORDER", "请检查缺集、重复、中文集号或乱序，应连续递增，首集为 " + first, 422);
    }
}

export function parseStoryboardSections(content: string): Array<{ index: number; epNum: number; duration: 15 | 30; body: string }> {
    const matches = [...content.matchAll(/(?:^|\n)##\s*分镜\s*(\d+)[（(]第\s*(\d+)\s*集\s*[·・]\s*(15|30)\s*秒[）)][^\n]*/g)];
    if (matches.length === 0) return [];
    return matches.map((m, i) => {
        const start = (m.index ?? 0) + m[0].length;
        const end = i + 1 < matches.length ? (matches[i + 1].index ?? content.length) : content.length;
        return {
            index: Number(m[1]),
            epNum: Number(m[2]),
            duration: Number(m[3]) === 30 ? 30 : 15,
            body: content.slice(start, end).trim(),
        };
    });
}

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
        let script = "";
        let canon = "";
        let episodes: string[] = [];

        if (options.kind === "g4") {
            scriptName = "check_g4_v22.py";
            targetRel = options.targetPath?.trim() || "04-剧本正文/剧本正文.md";
            if (targetRel === "04-剧本正文/剧本正文.md" && !(await fileExists(path.join(projectDir, targetRel)))) {
                targetRel = "04-剧本正文/第001-003集.md";
            }
            const targetAbs = resolveSafeProjectPath(projectDir, targetRel);
            if (!(await fileExists(targetAbs))) {
                throw new DramaGateError("TARGET_NOT_FOUND", `待校验剧本文件不存在: ${targetRel}`, 404);
            }
            script = await readFile(targetAbs, "utf8");
            episodes = writingEpisodes(script);
            const canonAbs = path.join(projectDir, CANON_FILE);
            args = [
                path.join(scriptsDir, scriptName),
                targetAbs,
                "--tier",
                options.tier ?? "1min",
                "--report-json",
                reportJsonPath,
            ];
            if (options.tier === "2min") {
                const config = path.join(projectDir, ".tier.json");
                if (await fileExists(config)) {
                    const { approver, date } = JSON.parse(await readFile(config, "utf8"));
                    if (approver && date) args.push("--special-approval", "已批准", "--special-config", config,
                        "--special-ver", "v1", "--special-approver", approver, "--special-date", date, "--special-scope", "本项目全部两分钟剧集");
                }
            }
            if (await fileExists(canonAbs)) {
                canon = await readFile(canonAbs, "utf8");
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
            if (targetRel === "08-AI制作衔接") {
                const trackDir = d3TrackSubDir(track);
                if (await fileExists(path.join(projectDir, trackDir))) {
                    targetRel = trackDir;
                } else if (await fileExists(path.join(projectDir, d3TrackSubDir(track === "S" ? "J" : "S")))) {
                    throw new DramaGateError("TARGET_NOT_FOUND", `轨道 ${track} 尚未生成镜头包`, 404);
                }
            }
            const resolvedTargetAbs = resolveSafeProjectPath(projectDir, targetRel);
            args = [
                path.join(scriptsDir, scriptName),
                resolvedTargetAbs,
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

        // Normalize Chinese headings only in the Python input copy.
        if (episodes.length) {
            const normalized = episodes.map((ep, i) => ep.replace(/^([ \t]*#{0,3}[ \t]*第[ \t]*)[^\s集]+(?=[ \t]*集)/u, (_, prefix) => prefix + (i + 1)));
            if (normalized.join("") !== episodes.join("")) {
                const prefix = script.slice(0, scriptIndex(script)[0].start);
                episodes = normalized;
                args[1] = path.join(tempDir, "normalized.md");
                await writeFile(args[1], prefix + normalized.join(""));
            }
        }
        const batches = [];
        if (episodes.length > 5) {
            for (let i = 0; i < episodes.length;) {
                const end = i + writingBatchSize(episodes.length - i);
                args[1] = path.join(tempDir, `batch-${i + 1}-${end}.md`);
                await writeFile(args[1], episodes.slice(i, end).join(""));
                const result = await executePython(args);
                if (!(await fileExists(reportJsonPath))) {
                    throw new DramaGateError("VALIDATOR_EXEC_FAILED", "未收到分批校验报告", 500);
                }
                const report: unknown = JSON.parse(await readFile(reportJsonPath, "utf8"));
                if (!report || typeof report !== "object" ||
                    !("blocks" in report) || !Array.isArray(report.blocks) ||
                    !("warnings" in report) || !Array.isArray(report.warnings)) {
                    throw new DramaGateError("INVALID_REPORT", "分批校验报告缺少诊断列表", 500);
                }
                await rm(reportJsonPath);
                batches.push({ ...result, report, blocks: report.blocks, warnings: report.warnings });
                i = end;
            }
        }
        const result = batches.length ? {
            exitCode: batches.find((batch) => batch.exitCode !== 0)?.exitCode ?? 0,
            stdout: batches.map((batch) => batch.stdout).join("\n"),
            stderr: batches.map((batch) => batch.stderr).join("\n"),
        } : await executePython(args);
        let report: unknown = null;

        if (batches.length) {
            report = {
                batches: batches.map((batch) => batch.report),
                blocks: batches.flatMap((batch) => batch.blocks),
                warnings: batches.flatMap((batch) => batch.warnings),
            };
        } else if (options.kind === "delivery") {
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

        const validation: ValidationRunSummary = {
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
        if (options.kind === "d3" && validation.passed && targetRel === d3TrackSubDir(options.track ?? "J")) {
            const board = path.join(projectDir, "08-AI制作衔接/文字分镜表.md");
            if (await fileExists(board)) {
                const sections = parseStoryboardSections(await readFile(board, "utf8"));
                const packs = new Set((await readdir(path.join(projectDir, targetRel))).filter(name => /^镜头\d+-/.test(name)));
                if (!sections.length || sections.length !== packs.size ||
                    sections.some(({ index, duration, body }, i) => !body || index !== i + 1 || !packs.has(`镜头${index}-${duration}秒`))) {
                    validation.passed = false;
                    validation.exitCode = 2;
                    validation.report = { verdict: "BLOCK", blocks: [{ rule: "D3_STORYBOARD", detail: "当前轨道镜头包与 G7B 文字分镜的数量、编号或时长不一致" }] };
                }
            }
        }
        if (options.kind !== "g4") return validation;
        let cardsPath = path.join(projectDir, "03-故事卡/分集故事卡.md");
        if (!(await fileExists(cardsPath))) {
            cardsPath = path.join(projectDir, "03-故事卡/第01-10集故事卡.md");
        }
        if (await fileExists(cardsPath)) {
            const count = writingEpisodes(await readFile(cardsPath, "utf8")).length;
            if (count && count !== episodes.length) {
                const data = report && typeof report === "object" ? report : {};
                const blocks = "blocks" in data && Array.isArray(data.blocks) ? data.blocks : [];
                validation.passed = false;
                validation.exitCode = 2;
                validation.report = {
                    ...data, verdict: "BLOCK",
                    blocks: [...blocks, { rule: "EPISODE_COUNT", detail: `正文 ${episodes.length} 集，故事卡 ${count} 集，请核对集数` }],
                };
            }
        }
        return checkCanonContinuity(canon, script, validation);
    } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
}
