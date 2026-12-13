import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Clapperboard, FolderOpen, Lock, Plus, RefreshCw, Sparkles, Upload, X } from "lucide-react";
import {
    createDramaProject,
    GATE_ORDER,
    isGateCompleted,
    listDramaProjects,
    SOURCE_MODE_LABELS,
    type DramaProjectState,
    type DramaSourceMode,
    type DramaTier,
    type GateRecord,
} from "./api";

function gateDotClass(rec: GateRecord): string {
    if (isGateCompleted(rec)) return "bg-emerald-500";
    if (rec.status === "GO") return "bg-amber-500/80";
    switch (rec.status) {
        case "IN_PROGRESS":
            return "bg-blue-500";
        case "RECYCLE":
            return "bg-amber-500";
        case "ESCALATED":
            return "bg-red-500";
        case "SKIPPED":
            return "bg-muted-foreground/30";
        default:
            return "bg-border";
    }
}

export default function DramaStudioPage() {
    const navigate = useNavigate();
    const [projects, setProjects] = useState<DramaProjectState[]>([]);
    const [workspaceRoot, setWorkspaceRoot] = useState("");
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [modalOpen, setModalOpen] = useState(false);

    const [name, setName] = useState("");
    const [sourceMode, setSourceMode] = useState<DramaSourceMode>("original");
    const [tier, setTier] = useState<DramaTier>("1min");
    const [sourceText, setSourceText] = useState("");
    const [uploadedName, setUploadedName] = useState("");
    const [creating, setCreating] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const data = await listDramaProjects();
            setProjects(data.projects);
            setWorkspaceRoot(data.workspaceRoot);
        } catch (err) {
            setError(err instanceof Error ? err.message : "无法读取短剧项目列表");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        const text = await file.text();
        setSourceText(text);
        setUploadedName(file.name);
        if (!name.trim()) {
            setName(file.name.replace(/\.[^.]+$/, ""));
        }
    };

    const handleCreate = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!name.trim()) return;
        setCreating(true);
        setError(null);
        try {
            const res = await createDramaProject({
                name: name.trim(),
                sourceMode,
                tier,
                sourceText: sourceText.trim() || undefined,
            });
            setModalOpen(false);
            setName("");
            setSourceText("");
            setUploadedName("");
            navigate(`/drama/${encodeURIComponent(res.project.id)}`);
        } catch (err) {
            setError(err instanceof Error ? err.message : "创建项目失败");
        } finally {
            setCreating(false);
        }
    };

    const g7PassedCount = projects.filter((p) => p.gates.G7.status === "GO").length;
    const d3ActiveCount = projects.filter((p) => p.d3Enabled).length;
    const escalatedCount = projects.filter((p) => GATE_ORDER.some((g) => p.gates[g].status === "ESCALATED")).length;

    return (
        <div className="mx-auto flex h-full w-full max-w-6xl flex-col gap-6 overflow-y-auto px-6 py-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
                <div>
                    <div className="flex items-center gap-2 text-lg font-semibold text-foreground">
                        <Clapperboard className="h-5 w-5 text-primary" />
                        <span>短剧工业生产大厅</span>
                        <span className="rounded bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
                            流程 v2.2
                        </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                        {GATE_ORDER.length} 道质量门硬锁 · Markdown 单正本落盘 · 确定性校验脚本 · D3 双轨无限画布衔接
                        {workspaceRoot ? ` · 工作区：${workspaceRoot}` : ""}
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => void load()}
                        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground hover:bg-accent"
                    >
                        <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
                        <span>刷新</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setModalOpen(true)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
                    >
                        <Plus className="h-4 w-4" />
                        <span>新建短剧项目</span>
                    </button>
                </div>
            </div>

            {error && (
                <div className="flex items-center gap-2 rounded-md border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-sm text-red-600 dark:text-red-400">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <div className="rounded-lg border border-border bg-card p-4">
                    <div className="text-xs text-muted-foreground">项目总数</div>
                    <div className="mt-1 text-2xl font-semibold text-foreground">{projects.length}</div>
                </div>
                <div className="rounded-lg border border-border bg-card p-4">
                    <div className="text-xs text-muted-foreground">G7 终审放行</div>
                    <div className="mt-1 flex items-center gap-1.5 text-2xl font-semibold text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-5 w-5" />
                        <span>{g7PassedCount}</span>
                    </div>
                </div>
                <div className="rounded-lg border border-border bg-card p-4">
                    <div className="text-xs text-muted-foreground">已进 D3 制作</div>
                    <div className="mt-1 flex items-center gap-1.5 text-2xl font-semibold text-blue-600 dark:text-blue-400">
                        <Sparkles className="h-5 w-5" />
                        <span>{d3ActiveCount}</span>
                    </div>
                </div>
                <div className="rounded-lg border border-border bg-card p-4">
                    <div className="text-xs text-muted-foreground">ESCALATED 冻结</div>
                    <div className="mt-1 flex items-center gap-1.5 text-2xl font-semibold text-red-600 dark:text-red-400">
                        <Lock className="h-5 w-5" />
                        <span>{escalatedCount}</span>
                    </div>
                </div>
            </div>

            {loading ? (
                <div className="py-12 text-center text-sm text-muted-foreground">正在加载短剧项目...</div>
            ) : projects.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-card/50 py-16 text-center">
                    <FolderOpen className="h-10 w-10 text-muted-foreground/60" />
                    <div className="mt-3 text-sm font-medium text-foreground">暂无短剧项目</div>
                    <p className="mt-1 text-xs text-muted-foreground">
                        点击右上角「新建短剧项目」按 L1·P0 立项分流初始化标准目录与 {GATE_ORDER.length} 道门禁状态机
                    </p>
                </div>
            ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                    {projects.map((project) => {
                        const required = GATE_ORDER.filter(g => project.gates[g].status !== "SKIPPED");
                        const goCount = required.filter((g) => isGateCompleted(project.gates[g])).length;
                        const activeRecord = project.gates[project.activeGate];
                        const isFrozen = GATE_ORDER.some((g) => project.gates[g].status === "ESCALATED");

                        return (
                            <button
                                key={project.id}
                                type="button"
                                onClick={() => navigate(`/drama/${encodeURIComponent(project.id)}`)}
                                className="group flex flex-col justify-between rounded-lg border border-border bg-card p-4 text-left transition-colors hover:border-primary/60 hover:bg-accent/30"
                            >
                                <div>
                                    <div className="flex items-start justify-between gap-2">
                                        <h3 className="line-clamp-1 text-base font-semibold text-foreground group-hover:text-primary">
                                            {project.name}
                                        </h3>
                                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                            {SOURCE_MODE_LABELS[project.sourceMode]}
                                        </span>
                                    </div>
                                    <p className="mt-1.5 line-clamp-2 min-h-[2rem] text-xs text-muted-foreground">
                                        {project.logline}
                                    </p>

                                    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                                        <span className="rounded border border-border px-1.5 py-0.5">{project.tier}</span>
                                        <span className="rounded border border-border px-1.5 py-0.5">{project.genre}</span>
                                        <span className="rounded border border-border px-1.5 py-0.5">Canon {project.canonVersion}</span>
                                        {project.upstreamReadOnly && (
                                            <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-blue-600 dark:text-blue-400">
                                                上游只读
                                            </span>
                                        )}
                                        {isFrozen && (
                                            <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-red-600 dark:text-red-400">
                                                已冻结
                                            </span>
                                        )}
                                    </div>
                                </div>

                                <div className="mt-4 border-t border-border/70 pt-3">
                                    <div className="flex items-center justify-between text-xs">
                                        <span className="font-medium text-foreground">
                                            当前：{project.activeGate} {activeRecord?.label}
                                        </span>
                                        <span className="text-muted-foreground">{goCount}/{required.length} Go</span>
                                    </div>
                                    <div className="mt-2 grid grid-cols-10 gap-1">
                                        {GATE_ORDER.map((g) => (
                                            <div
                                                key={g}
                                                title={`${g} ${project.gates[g].label}: ${isGateCompleted(project.gates[g]) ? "已完成" : project.gates[g].status}`}
                                                className={`h-1.5 rounded-full ${gateDotClass(project.gates[g])}`}
                                            />
                                        ))}
                                    </div>
                                </div>
                            </button>
                        );
                    })}
                </div>
            )}

            {modalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                    <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-border bg-popover p-5 text-popover-foreground shadow-lg">
                        <div className="flex items-center justify-between border-b border-border pb-3">
                            <h2 className="text-base font-semibold">新建短剧项目（L1·P0 立项分流）</h2>
                            <button
                                type="button"
                                onClick={() => setModalOpen(false)}
                                className="rounded p-1 text-muted-foreground hover:bg-accent"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>

                        <form onSubmit={handleCreate} className="mt-4 flex flex-col gap-3.5">
                            <div>
                                <label className="mb-1 block text-xs font-medium text-foreground">项目名称</label>
                                <input
                                    type="text"
                                    required
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    placeholder="例如：离婚当天我继承了千亿财团"
                                    className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                                />
                            </div>

                        <fieldset className="space-y-2">
                            <legend className="text-xs font-medium">选择创作来源</legend>
                            <div className="grid grid-cols-2 gap-2">
                                {(["original", "novel", "script", "video"] as const).map(mode =>
                                    <button key={mode} type="button" aria-pressed={sourceMode === mode}
                                        onClick={() => setSourceMode(mode)}
                                        className={"rounded-lg border p-3 text-left text-sm " +
                                            (sourceMode === mode ? "border-primary bg-primary/5 text-primary" : "hover:bg-accent")}>
                                        {SOURCE_MODE_LABELS[mode]}
                                        <span className="block text-xs text-muted-foreground">
                                            {{ original: "从创意或大纲开始", novel: "拆书并梳理主线", script: "导入已有剧本改编", video: "从参考视频文稿改编" }[mode]}
                                        </span>
                                    </button>)}
                            </div>
                        </fieldset>
                        <div>
                                <div>
                                    <label className="mb-1 block text-xs font-medium text-foreground">时长档位</label>
                                    <select
                                        value={tier}
                                        onChange={(e) => setTier(e.target.value as DramaTier)}
                                        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                                    >
                                        <option value="1min">1 分钟标准档</option>
                                        <option value="2min">2 分钟加长档</option>
                                    </select>
                                </div>
                            </div>

                            <div>
                                <div className="mb-1 flex items-center justify-between">
                                    <label className="text-xs font-medium text-foreground">
                                        故事创意、小说或剧本文稿（可选，创建后可提炼梗概）
                                    </label>
                                    <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-accent">
                                        <Upload className="h-3 w-3" />
                                        <span>上传 .txt / .md</span>
                                        <input
                                            type="file"
                                            accept=".txt,.md,.markdown,text/plain,text/markdown"
                                            onChange={(e) => void handleFileUpload(e)}
                                            className="hidden"
                                        />
                                    </label>
                                </div>
                                {uploadedName && (
                                    <div className="mb-1.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                                        已载入文件：{uploadedName}（{sourceText.length} 字符）
                                    </div>
                                )}
                                <textarea
                                    rows={4}
                                    value={sourceText}
                                    onChange={(e) => setSourceText(e.target.value)}
                                    placeholder="可直接粘贴小说章节、参考剧本或大纲原文；也可以留空，进入工作台后再发给 AI 总结提炼..."
                                    className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                                />
                            </div>

                            <div className="mt-2 flex justify-end gap-2 border-t border-border pt-3">
                                <button
                                    type="button"
                                    onClick={() => setModalOpen(false)}
                                    className="rounded-md border border-border px-3.5 py-1.5 text-sm text-foreground hover:bg-accent"
                                >
                                    取消
                                </button>
                                <button
                                    type="submit"
                                    disabled={creating || !name.trim()}
                                    className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                                >
                                    {creating ? "初始化目录中..." : "创建并进入工作台"}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
}
