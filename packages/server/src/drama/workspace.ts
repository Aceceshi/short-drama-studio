import { d3TrackSubDir } from "@infinite-canvas/shared/drama";
import { isScript, scriptWrite, writeScript, type Change } from "./revisions.js";
import { saveText } from "./writing.js";
import { access, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { CANON_FILE, NAME_HEADER, canonVersion, createCanon, reviseCanon } from "./canon.js";
import { createInitialGates, DramaGateError, isUpstreamReadOnlyPath } from "./gates.js";
import { PLACEHOLDER_PNG } from "./placeholder.js";
import type {
    CreateDramaProjectInput,
    DramaProjectFileItem,
    DramaProjectState,
    DramaSourceMode,
    DramaTier,
} from "./types.js";

const STATE_FILE_NAME = ".drama-studio.json";

export function resolveDramaWorkspaceRoot(fallbackDataDir?: string): string {
    if (process.env.SHORT_DRAMA_WORKSPACE_DIR) {
        return path.resolve(process.env.SHORT_DRAMA_WORKSPACE_DIR);
    }
    // Default to <repo-root>/workspace/projects when running inside 008short-drama-studio/app
    const cwd = process.cwd();
    const candidates = [
        path.resolve(cwd, "..", "workspace", "projects"),
        path.resolve(cwd, "..", "..", "workspace", "projects"),
        path.resolve(cwd, "..", "..", "..", "workspace", "projects"),
    ];
    for (const candidate of candidates) {
        const parentWorkspace = path.dirname(candidate);
        if (path.basename(parentWorkspace) === "workspace") {
            const rootDir = path.dirname(parentWorkspace);
            if (path.basename(rootDir).toLowerCase().includes("short-drama-studio")) {
                return candidate;
            }
        }
    }
    return path.resolve(fallbackDataDir ?? cwd, "drama-projects");
}

function slugifyProjectId(name: string): string {
    const cleaned = name
        .trim()
        .replace(/[^\p{L}\p{N}_-]+/gu, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
    const suffix = randomUUID().slice(0, 6);
    return cleaned ? `${cleaned}-${suffix}` : `drama-${suffix}`;
}

export function resolveSafeProjectPath(projectDir: string, relativePath: string): string {
    const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normalized || normalized.includes("..") || path.isAbsolute(normalized)) {
        throw new DramaGateError("INVALID_PATH", `非法文件路径: ${relativePath}`, 400);
    }
    const target = path.resolve(projectDir, normalized);
    const resolvedRoot = path.resolve(projectDir);
    if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${path.sep}`)) {
        throw new DramaGateError("INVALID_PATH", `文件路径越界: ${relativePath}`, 400);
    }
    return target;
}

async function exists(filePath: string): Promise<boolean> {
    try {
        await access(filePath);
        return true;
    } catch {
        return false;
    }
}

export class DramaWorkspaceStore {
    constructor(public readonly rootDir: string) {}

    async ensureRoot(): Promise<void> {
        await mkdir(this.rootDir, { recursive: true });
    }

    getProjectDir(projectId: string): string {
        if (!projectId || projectId.includes("..") || projectId.includes("/") || projectId.includes("\\")) {
            throw new DramaGateError("INVALID_PROJECT_ID", `非法项目 ID: ${projectId}`, 400);
        }
        return path.join(this.rootDir, projectId);
    }

    async listProjects(): Promise<DramaProjectState[]> {
        await this.ensureRoot();
        const entries = await readdir(this.rootDir, { withFileTypes: true });
        const projects: DramaProjectState[] = [];
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const statePath = path.join(this.rootDir, entry.name, STATE_FILE_NAME);
            if (!(await exists(statePath))) continue;
            try {
                projects.push(await this.getProject(entry.name));
            } catch {
                // Ignore corrupted directories when listing
            }
        }
        projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return projects;
    }

    async getProject(projectId: string): Promise<DramaProjectState> {
        const statePath = path.join(this.getProjectDir(projectId), STATE_FILE_NAME);
        if (!(await exists(statePath))) {
            throw new DramaGateError("PROJECT_NOT_FOUND", `找不到短剧项目: ${projectId}`, 404);
        }
        const raw = await readFile(statePath, "utf8");
        const project = JSON.parse(raw) as DramaProjectState;
        if (!project.gates.G7B) {
            const g8 = project.gates.G8;
            project.gates.G7B = {
                id: "G7B",
                label: "剧本文字分镜",
                phase: "L4·D3-2",
                status: g8 && g8.status !== "LOCKED" ? "GO" : project.gates.G7?.status === "GO" ? "IN_PROGRESS" : "LOCKED",
                recycleCount: 0,
                executed: Boolean(g8 && g8.status !== "LOCKED"),
                updatedAt: project.updatedAt,
            };
            if (project.gates.G7B.status === "IN_PROGRESS") project.activeGate = "G7B";
        }
        const canonFile = path.join(this.getProjectDir(projectId), CANON_FILE);
        if (await exists(canonFile)) {
            project.canonVersion = canonVersion(await readFile(canonFile, "utf8")) ?? project.canonVersion;
        }
        return project;
    }

    async saveProject(state: DramaProjectState): Promise<void> {
        const projectDir = this.getProjectDir(state.id);
        await mkdir(projectDir, { recursive: true });
        const statePath = path.join(projectDir, STATE_FILE_NAME);
        await saveText(statePath, `${JSON.stringify(state, null, 2)}\n`);
    }

    async createProject(input: CreateDramaProjectInput): Promise<DramaProjectState> {
        const name = input.name?.trim();
        if (!name) {
            throw new DramaGateError("INVALID_NAME", "短剧项目名称不能为空", 400);
        }
        const sourceMode: DramaSourceMode = input.sourceMode ?? "original";
        const tier: DramaTier = input.tier ?? "1min";
        const genre = input.genre?.trim() || "待 AI 提炼";
        const logline = input.logline?.trim() || "请先上传或粘贴剧本/原文，点击「AI 提炼立项摘要」自动生成。";
        const sourceText = input.sourceText?.trim() || "";
        const now = new Date().toISOString();
        const id = slugifyProjectId(name);
        const projectDir = this.getProjectDir(id);

        await mkdir(projectDir, { recursive: true });
        const subdirs = [
            "03-故事卡",
            "04-剧本正文",
            "07-交付包",
            "08-AI制作衔接",
        ];
        for (const dir of subdirs) {
            await mkdir(path.join(projectDir, dir), { recursive: true });
        }

        const templates: Array<{ rel: string; content: string }> = [
            {
                rel: "01-立项评分与分流卡.md",
                content: `# 01 立项评分与分流卡\n\n- 项目名称：${name}\n- 来源模式：${sourceMode}\n- 时长档位：${tier}\n- 题材类型：${genre}\n- 一句话梗概：${logline}\n- 当前门禁：G1（L1·P0）\n\n## 立项九宫格与分流结论\n\n- [ ] 核心爽点与受众确认\n- [ ] 商业化钩子与付费卡点规划\n- [ ] G1 人工拍板结论：待评审\n`,
            },
            {
                rel: "02-方向卡与两版大纲.md",
                content: `# 02 方向卡与两版大纲\n\n> 前置门禁要求：需 G1${sourceMode === "original" ? "" : " 及 G1A"} 放行后施工。\n\n## 方向 A（强冲突快节奏）\n\n待填写。\n\n## 方向 B（强反转悬念）\n\n待填写。\n`,
            },
            {
                rel: "03-故事卡/分集故事卡.md",
                content: "# 分集故事卡\n",
            },
            {
                rel: "04-剧本正文/剧本正文.md",
                content: "",
            },
            {
                rel: "05-审稿与会诊记录.md",
                content: `# 05 审稿与会诊记录\n\n记录 G2 / G5 / G6 阶段的多视角会诊意见与 Recycle 问题单闭环。\n`,
            },
            {
                rel: CANON_FILE,
                content: createCanon(now),
            },
            {
                rel: "07-交付自检清单.md",
                content: `# 07 交付自检清单\n\n- [ ] D1 100% 人类全本盲读签字完成\n- [ ] 07-交付包 五件套完整且通过 check_delivery.py 净化检查\n`,
            },
        ];

        if (sourceText) {
            templates.unshift({
                rel: "00-原始源文本.md",
                content: `# 00 原始源文本\n\n${sourceText}\n`,
            });
        }

        if (sourceMode !== "original") {
            templates.splice(1, 0, {
                rel: "01A-改编源文本提取与拆书映射.md",
                content: `# 01A 改编源文本提取与拆书映射\n\n- 源类型：${sourceMode}\n\n## 新旧人名唯一映射表\n\n${NAME_HEADER}\n| --- | --- | --- | --- |\n`,
            });
        }

        for (const item of templates) {
            const fullPath = resolveSafeProjectPath(projectDir, item.rel);
            await mkdir(path.dirname(fullPath), { recursive: true });
            await writeFile(fullPath, item.content, "utf8");
        }

        const state: DramaProjectState = {
            id,
            name,
            sourceMode,
            tier,
            genre,
            logline,
            canonVersion: "v1.0",
            activeGate: "G1",
            upstreamReadOnly: false,
            d3Enabled: false,
            d3SpendAuthorized: false,
            totalRecycleCount: 0,
            gates: createInitialGates(sourceMode, now),
            recycleTickets: [],
            createdAt: now,
            updatedAt: now,
        };

        await this.saveProject(state);
        return state;
    }

    async listFiles(projectId: string): Promise<DramaProjectFileItem[]> {
        const project = await this.getProject(projectId);
        const projectDir = this.getProjectDir(projectId);
        const items: DramaProjectFileItem[] = [];

        const walk = async (dir: string, relBase: string) => {
            const entries = await readdir(dir, { withFileTypes: true });
            entries.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
            for (const entry of entries) {
                if (entry.name === STATE_FILE_NAME || entry.name.startsWith(".")) continue;
                const full = path.join(dir, entry.name);
                const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
                if (entry.isDirectory()) {
                    await walk(full, rel);
                } else {
                    const info = await stat(full);
                    const isPlaceholder = entry.isFile() && info.size === PLACEHOLDER_PNG.length &&
                        /\.png$/i.test(entry.name) && (await readFile(full)).equals(PLACEHOLDER_PNG);
                    items.push({
                        path: rel,
                        name: entry.name,
                        directory: relBase || ".",
                        readOnly: project.upstreamReadOnly && isUpstreamReadOnlyPath(rel),
                        size: info.size,
                        isPlaceholder,
                        updatedAt: info.mtime.toISOString(),
                    });
                }
            }
        };

        await walk(projectDir, "");
        return items;
    }

    async readProjectFile(projectId: string, relativePath: string): Promise<{ path: string; content: string; readOnly: boolean }> {
        const project = await this.getProject(projectId);
        const projectDir = this.getProjectDir(projectId);
        let fullPath = resolveSafeProjectPath(projectDir, relativePath);
        if (!(await exists(fullPath))) {
            const legacy = relativePath === "03-故事卡/分集故事卡.md"
                ? "03-故事卡/第01-10集故事卡.md"
                : relativePath === "04-剧本正文/剧本正文.md"
                  ? "04-剧本正文/第001-003集.md"
                  : null;
            if (legacy) fullPath = resolveSafeProjectPath(projectDir, legacy);
        }
        if (!(await exists(fullPath))) {
            throw new DramaGateError("FILE_NOT_FOUND", `文件不存在: ${relativePath}`, 404);
        }
        const content = await readFile(fullPath, "utf8");
        return {
            path: relativePath.replace(/\\/g, "/"),
            content,
            readOnly: project.upstreamReadOnly && isUpstreamReadOnlyPath(relativePath),
        };
    }

    async writeProjectFile(projectId: string, relativePath: string, content: string, source: "editor" | "G1A" = "editor", change: Change = { source: "文件编辑" }): Promise<{ path: string; savedAt: string }> {
        const dir = this.getProjectDir(projectId);
        const rel = path.relative(dir, resolveSafeProjectPath(dir, relativePath)).split(path.sep).join("/");
        const write = () => this.writeFileContent(projectId, relativePath, content, source, change);
        return isScript(rel) ? scriptWrite(dir, write) : write();
    }

    private async writeFileContent(projectId: string, relativePath: string, content: string, source: "editor" | "G1A", change: Change) {
        const project = await this.getProject(projectId);
        if (project.upstreamReadOnly && isUpstreamReadOnlyPath(relativePath)) {
            throw new DramaGateError(
                "UPSTREAM_READ_ONLY",
                `项目已进入 D3 制作阶段，上游目录文件 ${relativePath} 已被物理锁定为只读。如需回改请先执行跨门 Recycle。`,
                403,
            );
        }
        const projectDir = this.getProjectDir(projectId);
        const fullPath = resolveSafeProjectPath(projectDir, relativePath);
        const now = new Date().toISOString();
        if (fullPath === path.resolve(projectDir, CANON_FILE)) {
            const previous = await readFile(fullPath, "utf8");
            content = reviseCanon(previous, content, now, source);
            if (previous === content) return { path: CANON_FILE, savedAt: project.updatedAt };
            const gate = project.gates[project.activeGate];
            if ((gate.id === "G4" || gate.id === "G6") && (gate.status === "IN_PROGRESS" || gate.status === "RECYCLE")) {
                gate.validationPassed = undefined;
                gate.updatedAt = now;
                if (project.lastValidation?.kind === "g4") project.lastValidation = undefined;
            } else if (project.gates.G4.status === "GO" || gate.status === "ESCALATED") {
                throw new DramaGateError("CANON_REVIEW_REQUIRED", "请先退回 G4 或进入 G6 复核，再修改 Canon。", 409);
            }
            const history = path.join(projectDir, ".canon");
            await mkdir(history, { recursive: true });
            await writeFile(path.join(history, `${project.canonVersion}-${randomUUID()}.md`), previous, { flag: "wx" });
            project.canonVersion = canonVersion(content) ?? project.canonVersion;
        }
        await mkdir(path.dirname(fullPath), { recursive: true });
        const rel = path.relative(projectDir, fullPath).split(path.sep).join("/");
        if (isScript(rel)) await writeScript(projectDir, project, content, change);
        else await writeFile(fullPath, content, "utf8");
        if (rel.startsWith(d3TrackSubDir(project.d3Track ?? "J") + "/") || rel.startsWith("08-AI制作衔接/镜头")) {
            project.gates.G8.validationPassed = undefined;
            if (project.lastValidation?.kind === "d3") project.lastValidation = undefined;
        }
        project.updatedAt = now;
        await this.saveProject(project);
        return { path: relativePath.replace(/\\/g, "/"), savedAt: now };
    }
}
