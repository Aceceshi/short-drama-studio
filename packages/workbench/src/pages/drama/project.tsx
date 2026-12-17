import { AssetReview, collectReferences, referencesShot, type ReferenceReview } from "./asset-review";
import { StageEditor } from "./stage-editor";
import { lastStage, rememberStage, StudioNav } from "./studio-nav";
import { ScriptDesk } from "./script-desk";
import { GenerationControl } from "./generation-control";
import { CanvasDialog } from "@workbench/components/canvas/canvas-dialog";
import { sha256 } from "@infinite-canvas/shared/utils/sha256";
import { d3TrackSubDir, firstPromptPath } from "@infinite-canvas/shared/drama";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CanvasNodeType } from "@infinite-canvas/shared/canvas/schema/canvas";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import {
    AlertTriangle,
    ArrowLeft,
    ArrowRight,
    CheckCircle2,
    Circle,
    FileText,
    Lock,
    Maximize2,
    Play,
    RotateCcw,
    Save,
    ShieldAlert,
    ShieldCheck,
    Sparkles,
    Unlock,
    Upload,
    Wrench,
    X,
} from "lucide-react";
import {
    autofixDramaGate,
    bindD3Canvas,
    extractDramaSummary,
    GATE_ORDER,
    getDramaProject,
    isGateCompleted,
    listDramaTextModels,
    readDramaFile,
    runDramaGateStep,
    runDramaValidator,
    setD3SpendAuthorization,
    setD3Track as updateD3Track,
    SOURCE_MODE_LABELS,
    transitionDramaGate,
    writeDramaFile,
    type AvailableTextModel,
    type DramaProjectFileItem,
    type DramaProjectState,
    type GateId,
    type GateRecord,
    type ValidationKind,
} from "./api";

const GATE_STEP_CONFIG: Record<
    GateId,
    {
        button: string;
        desc: string;
        needsModel: boolean;
        validationKind?: ValidationKind;
        validationLabel?: string;
        supportsAutofix?: boolean;
        primaryFiles: string[];
    }
> = {
    G1: {
        button: "AI 生成立项评分与分流卡",
        desc: "先上传或粘贴原文提炼题材梗概，再生成 01-立项评分与分流卡.md",
        needsModel: true,
        primaryFiles: ["01-立项评分与分流卡.md", "00-原始源文本.md"],
    },
    G1A: {
        button: "AI 执行拆书与新旧人名映射",
        desc: "提取原著核心主线并同步禁用旧名表到 06-Canon圣经与伏笔台账.md",
        needsModel: true,
        primaryFiles: ["01A-改编源文本提取与拆书映射.md", "06-Canon圣经与伏笔台账.md"],
    },
    G2: {
        button: "AI 生成方向卡与两版大纲",
        desc: "输出 A/B 两版方向与前 10 集结构大纲到 02-方向卡与两版大纲.md",
        needsModel: true,
        primaryFiles: ["02-方向卡与两版大纲.md"],
    },
    G3: {
        button: "AI 生成分集故事卡",
        desc: "先规划全剧阶段大纲，再按锁定方向每批生成 3–5 集。中断后再次执行可续跑。",
        needsModel: true,
        primaryFiles: ["03-故事卡/分集故事卡.md"],
    },
    G4: {
        button: "续写下一批或复验全稿",
        desc: "每批续写 3–5 集并更新《批次审稿与伏笔》，全稿完成后逐批校验。",
        needsModel: true,
        validationKind: "g4",
        validationLabel: "重新运行 G4 正文与旧名防泄露校验",
        supportsAutofix: true,
        primaryFiles: ["04-剧本正文/剧本正文.md"],
    },
    G5: {
        button: "AI 执行四视角防和稀泥会诊",
        desc: "从买量、导演、编剧多视角生成 05-审稿与会诊记录.md",
        needsModel: true,
        primaryFiles: ["05-审稿与会诊记录.md"],
    },
    G6: {
        button: "生成台词精修草稿",
        desc: "分批精修并复检。请打开修订草稿审阅，采用时自动备份原稿。",
        needsModel: true,
        validationKind: "g4",
        validationLabel: "重新运行 G4 复检校验",
        supportsAutofix: true,
        primaryFiles: ["04-剧本正文/剧本正文.md"],
    },
    G7: {
        button: "一键打包 07-交付包五件套并校验",
        desc: "自动清洗内部流程词、生成五件套并运行 check_delivery.py，PASS 后方可放行",
        needsModel: false,
        validationKind: "delivery",
        validationLabel: "重新运行 G7 五件套净化校验",
        primaryFiles: ["07-交付包/01-故事梗概与亮点.md", "07-交付自检清单.md"],
    },
    G7B: {
        button: "AI 拆解剧本文字分镜",
        desc: "按选定的单个分镜时长（15秒/30秒）将定稿剧本拆为文字分镜表，审核放行后进入 G8 一一生成视频提示词",
        needsModel: true,
        primaryFiles: ["08-AI制作衔接/文字分镜表.md"],
    },
    G8: {
        button: "AI 生成 D3 提示词包并校验",
        desc: "锁定上游 01-07 为只读，按 G7B 文字分镜一一对应生成 08-AI制作衔接 视频提示词包并运行 check_d3_package.py",
        needsModel: true,
        validationKind: "d3",
        validationLabel: "重新运行 G8 D3 双轨校验",
        supportsAutofix: true,
        primaryFiles: [],
    },
};

interface ParsedIssue {
    rule: string;
    location: string;
    detail: string;
}

function parseValidationIssues(report: unknown): { blocks: ParsedIssue[]; warnings: ParsedIssue[] } {
    const blocks: ParsedIssue[] = [];
    const warnings: ParsedIssue[] = [];
    if (!report || typeof report !== "object") return { blocks, warnings };
    const obj = report as Record<string, unknown>;

    const pushList = (rawList: unknown, target: ParsedIssue[]) => {
        if (!Array.isArray(rawList)) return;
        for (const item of rawList) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            const rule = String(rec.rule ?? "CHECK");
            const locParts: string[] = [];
            if (rec.ep != null) locParts.push(`第${rec.ep}集`);
            if (rec.target) locParts.push(String(rec.target));
            if (rec.line != null) locParts.push(`行${rec.line}`);
            target.push({
                rule,
                location: locParts.join(" · "),
                detail: String(rec.detail ?? rec.message ?? JSON.stringify(rec)),
            });
        }
    };

    pushList(obj.blocks, blocks);
    pushList(obj.warnings, warnings);

    // Compatibility with check_delivery.py JSON shape
    if (Array.isArray(obj.missing_files) && obj.missing_files.length > 0) {
        blocks.push({
            rule: "MISSING",
            location: "07-交付包",
            detail: `缺失必需交付文件：${obj.missing_files.join("、")}`,
        });
    }
    if (Array.isArray(obj.files)) {
        for (const f of obj.files) {
            if (!f || typeof f !== "object") continue;
            const rec = f as Record<string, unknown>;
            const hits = Number(rec.forbidden_hits ?? 0);
            if (hits > 0) {
                const sample = Array.isArray(rec.hits_sample) ? rec.hits_sample.join("、") : "";
                blocks.push({
                    rule: "FORBIDDEN",
                    location: String(rec.file ?? ""),
                    detail: `检出 ${hits} 处禁用内部流程词${sample ? `（示例：${sample}）` : ""}`,
                });
            }
        }
    }

    return { blocks, warnings };
}

function gateBadgeStyle(rec: GateRecord, selected: boolean): string {
    const ring = selected ? "ring-2 ring-primary ring-offset-1 ring-offset-background" : "";
    if (isGateCompleted(rec)) {
        return `border-emerald-500/70 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 ${ring}`;
    }
    if (rec.status === "GO") {
        // Legacy GO record missing execution or validation
        return `border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300 ${ring}`;
    }
    switch (rec.status) {
        case "IN_PROGRESS":
            return `border-blue-500/60 bg-blue-500/15 text-blue-700 dark:text-blue-300 ${ring}`;
        case "RECYCLE":
            return `border-amber-500/60 bg-amber-500/15 text-amber-700 dark:text-amber-300 ${ring}`;
        case "ESCALATED":
            return `border-red-500/70 bg-red-500/15 text-red-700 dark:text-red-300 ${ring}`;
        case "SKIPPED":
            return `border-border/50 bg-muted/40 text-muted-foreground/60 ${ring}`;
        default:
            return `border-border bg-card text-muted-foreground ${ring}`;
    }
}

function gateStatusText(rec: GateRecord): string {
    if (isGateCompleted(rec)) return "已完成";
    if (rec.status === "GO") return "待补全";
    switch (rec.status) {
        case "IN_PROGRESS":
            return "进行中";
        case "RECYCLE":
            return "返工中";
        case "ESCALATED":
            return "已冻结";
        case "SKIPPED":
            return "跳过";
        default:
            return "未解锁";
    }
}

export default function DramaProjectPage() {
    const { projectId = "" } = useParams();
    const navigate = useNavigate();
    const [query] = useSearchParams();

    const [project, setProject] = useState<DramaProjectState | null>(null);
    const [files, setFiles] = useState<DramaProjectFileItem[]>([]);
    const [deskOpen, setDeskOpen] = useState(false);
    const [fileRevision, setFileRevision] = useState(0);
    const [initialEpisode, setInitialEpisode] = useState<number>();
    const [advanced, setAdvanced] = useState(false);
    const [events, setEvents] = useState<string[]>([]);
    const [logOpen, setLogOpen] = useState(false);
    const [selectedGate, setSelectedGate] = useState<GateId>("G1");
    const [episodeCount, setEpisodeCount] = useState("10");
    const [selectedFile, setSelectedFile] = useState<string>("");
    const [editorContent, setEditorContent] = useState("");
    const [fileReadOnly, setFileReadOnly] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [direction, setDirection] = useState("");
    const [approver, setApprover] = useState("");
    const requestId = useRef(0);
    const fileBase = useRef("");
    useEffect(() => {
        if (!dirty) return;
        const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [dirty]);

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [validating, setValidating] = useState(false);
    const [busyGate, setBusyGate] = useState(false);
    const [runningGateStep, setRunningGateStep] = useState(false);
    const [autofixing, setAutofixing] = useState(false);
    const [extracting, setExtracting] = useState(false);
    const [review, setReview] = useState<ReferenceReview>();
    const [openingCanvas, setOpeningCanvas] = useState(false);
    const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);
    useEffect(() => {
        if (message) setEvents(prev => [...prev, new Date().toLocaleTimeString() + " · " + message.text]);
    }, [message]);

    const [showRecycleBox, setShowRecycleBox] = useState(false);
    const [recycleReason, setRecycleReason] = useState("");
    const [recycleTarget, setRecycleTarget] = useState<GateId>("G1");
    const [unfreezeApprover, setUnfreezeApprover] = useState("总制片");
    const [d3Track, setD3Track] = useState<"J" | "S">("J");
    const [d3ShotDuration, setD3ShotDuration] = useState<15 | 30>(15);

    const [textModels, setTextModels] = useState<AvailableTextModel[]>([]);
    const [selectedModelKey, setSelectedModelKey] = useState("");
    const [extractInput, setExtractInput] = useState("");
    const [showWarnings, setShowWarnings] = useState(false);
    const [reportModalOpen, setReportModalOpen] = useState(false);

    const working = saving || busyGate || runningGateStep || extracting || autofixing || validating || openingCanvas;
    const blocked = () => {
        if (dirty) setMessage({ type: "err", text: "请先保存或放弃当前修改" });
        return dirty || working;
    };
    const openFile = useCallback(
        async (filePath: string) => {
            if (!projectId || !filePath) return;
            try {
                const ticket = ++requestId.current;
                const res = await readDramaFile(projectId, filePath);
                if (ticket !== requestId.current) return;
                fileBase.current = res.file.base;
                setSelectedFile(res.file.path);
                setFileRevision(prev => prev + 1);
                setEditorContent(res.file.content);
                setFileReadOnly(res.file.readOnly);
                setDirty(false);
            } catch (err) {
                setMessage({ type: "err", text: err instanceof Error ? err.message : "读取文件失败" });
            }
        },
        [projectId],
    );

    const focusGateFile = useCallback(
        (gate: GateId, fileList: DramaProjectFileItem[], track: "S" | "J") => {
            requestId.current++;
            setSelectedFile("");
            setEditorContent("");
            setFileReadOnly(true);
            if (gate === "G8") {
                const first = firstPromptPath(fileList, track);
                if (first) void openFile(first.path);
                return;
            }
            const preferred = GATE_STEP_CONFIG[gate].primaryFiles;
            for (const candidate of preferred) {
                if (fileList.some((f) => f.path === candidate)) {
                    void openFile(candidate);
                    return;
                }
            }
            // 没有阶段产物时保留空态，避免误改其他阶段文件。
        },
        [openFile],
    );

    const loadProject = useCallback(async (requested?: GateId) => {
        if (!projectId) return;
        setLoading(true);
        try {
            const res = await getDramaProject(projectId);
            setProject(res.project);
            setFiles(res.files);
            setDirection(res.project.direction ?? "");
            setEpisodeCount(String(res.project.episodeCount ?? 10));
            const path = query.get("shot");
            const source = !requested && path && path.endsWith("/视频生成提示词.md") && res.files.some(f => f.path === path);
            const target = source ? "G8" : requested ?? lastStage(res.project);
            setSelectedGate(target);
            setRecycleTarget(target);
            setDeskOpen(!requested && target === "G4");
            rememberStage(projectId, target);
            if (res.project.d3Track) setD3Track(res.project.d3Track);
            if (res.project.d3ShotDuration === 15 || res.project.d3ShotDuration === 30) setD3ShotDuration(res.project.d3ShotDuration);
            if (source) void openFile(path);
            else focusGateFile(target, res.files, res.project.d3Track ?? "J");
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : "加载项目失败" });
        } finally {
            setLoading(false);
        }
    }, [focusGateFile, openFile, projectId, query]);

    useEffect(() => {
        void loadProject();
    }, [loadProject]);

    useEffect(() => {
        void listDramaTextModels()
            .then((res) => {
                setTextModels(res.models);
                if (res.models.length > 0) {
                    const first = res.models[0];
                    setSelectedModelKey(`${first.groupId}::${first.model}::${first.scriptId}`);
                }
            })
            .catch(() => {});
    }, []);

    const selectedModel = useMemo(
        () => textModels.find((m) => `${m.groupId}::${m.model}::${m.scriptId}` === selectedModelKey),
        [selectedModelKey, textModels],
    );

    const handleSelectGate = (gid: GateId, episode?: number) => {
        if (blocked()) return;
        setInitialEpisode(episode);
        rememberStage(projectId, gid);
        setDeskOpen(!advanced && gid === "G4");
        setSelectedGate(gid);
        setRecycleTarget(gid);
        setShowRecycleBox(false);
        focusGateFile(gid, files, d3Track);
    };

    const handleSaveFile = async () => {
        if (!projectId || !selectedFile || fileReadOnly) return;
        setSaving(true);
        setMessage(null);
        try {
            await writeDramaFile(projectId, selectedFile, editorContent, fileBase.current);
            setDirty(false);
            {
                try {
                    const [saved, refreshed] = await Promise.all([
                        readDramaFile(projectId, selectedFile),
                        getDramaProject(projectId),
                    ]);
                    fileBase.current = saved.file.base;
                    setEditorContent((current) => current === editorContent ? saved.file.content : current);
                    setProject(refreshed.project);
                    setFiles(refreshed.files);
                } catch {
                    setMessage({ type: "err", text: "文件已保存，状态刷新失败，请重新打开项目。" });
                    return;
                }
            }
            setMessage({ type: "ok", text: `已保存 ${selectedFile}` });
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : "保存失败" });
        } finally {
            setSaving(false);
        }
    };

    const handleUploadScriptForExtract = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        const text = await file.text();
        setExtractInput(text);
        setMessage({ type: "ok", text: `已载入 ${file.name}（${text.length} 字符），点击「AI 提炼题材与梗概」即可生成` });
    };

    const handleExtractSummary = async () => {
        if (blocked()) return;
        if (!project) return;
        if (!selectedModel) {
            setMessage({ type: "err", text: "请先在右上角「设置 → 渠道」配置一个文本模型" });
            return;
        }
        setExtracting(true);
        setMessage(null);
        try {
            const fallbackPath = files.find((f) => f.path === "00-原始源文本.md")?.path ?? selectedFile;
            const res = await extractDramaSummary(project.id, {
                groupId: selectedModel.groupId,
                model: selectedModel.model,
                scriptId: selectedModel.scriptId,
                text: extractInput.trim() || undefined,
                filePath: extractInput.trim() ? undefined : fallbackPath,
            });
            setProject(res.project);
            setFiles(res.files);
            setExtractInput("");
            await openFile("01-立项评分与分流卡.md");
            setMessage({ type: "ok", text: `AI 提炼完成：题材「${res.summary.genre}」，已同步写入立项卡` });
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : "AI 提炼失败" });
        } finally {
            setExtracting(false);
        }
    };

    const handleRunGateStep = async (acceptDraft = false) => {
        if (blocked()) return;
        if (!project) return;
        const cfg = GATE_STEP_CONFIG[selectedGate];
        if (!acceptDraft && cfg.needsModel && !selectedModel) {
            setMessage({ type: "err", text: "请先在右上角「设置 → 渠道」配置一个文本模型" });
            return;
        }
        const confirmScript = selectedGate === "G4" && project.reconcileScript;
        if (confirmScript && !window.confirm("故事卡已更新。请先核对并修订已有正文。确认正文与新故事卡一致并继续？")) return;
        setRunningGateStep(true);
        setMessage(null);
        try {
            const res = await runDramaGateStep(project.id, selectedGate, {
                confirmScript,
                acceptDraft,
                specialApprover: approver,
                episodeCount: selectedGate === "G3" ? Number(episodeCount) : undefined,
                model: selectedModel
                    ? { groupId: selectedModel.groupId, model: selectedModel.model, scriptId: selectedModel.scriptId }
                    : undefined,
                track: selectedGate === "G8" ? d3Track : undefined,
                shotDuration: selectedGate === "G7B" || selectedGate === "G8" ? d3ShotDuration : undefined,
            });
            setProject(res.project);
            setFiles(res.files);
            await openFile(res.outputFile);
            setMessage({
                type: res.validation && !res.validation.passed ? "err" : "ok",
                text: res.summary,
            });
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : `执行 ${selectedGate} 步骤失败` });
        } finally {
            setRunningGateStep(false);
        }
    };

    const handleAutofix = async () => {
        if (blocked()) return;
        if (!project) return;
        if (!selectedModel) {
            setMessage({ type: "err", text: "自动返修需要文本模型，请先在右上角「设置 → 渠道」配置" });
            return;
        }
        setAutofixing(true);
        setMessage(null);
        try {
            const res = await autofixDramaGate(project.id, selectedGate, {
                model: { groupId: selectedModel.groupId, model: selectedModel.model, scriptId: selectedModel.scriptId },
                track: selectedGate === "G8" ? d3Track : undefined,
                shotDuration: selectedGate === "G7B" || selectedGate === "G8" ? d3ShotDuration : undefined,
            });
            setProject(res.project);
            setFiles(res.files);
            await openFile(res.outputFile);
            setMessage({
                type: res.validation?.passed ? "ok" : "err",
                text: res.summary,
            });
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : "自动返修失败" });
        } finally {
            setAutofixing(false);
        }
    };

    const handleRunValidation = async (kind: ValidationKind) => {
        if (blocked()) return;
        if (!project) return;
        setValidating(true);
        setMessage(null);
        try {
            const targetPath =
                kind === "g4"
                    ? "04-剧本正文/剧本正文.md"
                    : kind === "delivery"
                      ? "07-交付包"
                      : undefined;
            const res = await runDramaValidator(project.id, {
                kind,
                targetPath,
                tier: project.tier,
                track: kind === "d3" ? d3Track : undefined,
            });
            setProject(res.project);
            setMessage({
                type: res.validation.passed ? "ok" : "err",
                text: `${res.validation.command} 退出码 ${res.validation.exitCode}（${res.validation.passed ? "校验通过" : "存在硬拦截，需修复后方可放行"}）`,
            });
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : "运行校验脚本失败" });
        } finally {
            setValidating(false);
        }
    };

    const handleGateAction = async (action: "start" | "go" | "recycle" | "unfreeze") => {
        if (blocked()) return;
        if (!project) return;
        setBusyGate(true);
        setMessage(null);
        try {
            const res = await transitionDramaGate(project.id, selectedGate, {
                action,
                direction: selectedGate === "G2" ? direction : undefined,
                note: action === "recycle" || action === "unfreeze" ? recycleReason.trim() : undefined,
                targetGate: action === "recycle" ? recycleTarget : undefined,
                approver: action === "unfreeze" ? unfreezeApprover : undefined,
            });
            setProject(res.project);
            setFiles(res.files);
            rememberStage(projectId, res.project.activeGate);
            setDeskOpen(!advanced && res.project.activeGate === "G4");
            setSelectedGate(res.project.activeGate);
            setRecycleTarget(res.project.activeGate);
            setRecycleReason("");
            setShowRecycleBox(false);
            focusGateFile(res.project.activeGate, res.files, res.project.d3Track ?? "J");
            setMessage({ type: "ok", text: `门禁 ${selectedGate} 已${action === "go" ? "放行并进入下一步" : "更新状态"}` });
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : "门禁流转被拦截" });
        } finally {
            setBusyGate(false);
        }
    };

    const handleToggleSpendAuth = async () => {
        if (!project) return;
        setMessage(null);
        try {
            const res = await setD3SpendAuthorization(project.id, !project.d3SpendAuthorized);
            setProject(res.project);
            setMessage({
                type: "ok",
                text: res.project.d3SpendAuthorized ? "已开启 D3 消费授权开关" : "已锁定 D3 消费授权开关",
            });
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : "切换消费授权失败" });
        }
    };

    const activeGateRecord = useMemo(() => (project ? project.gates[selectedGate] : null), [project, selectedGate]);
    const stepConfig = GATE_STEP_CONFIG[selectedGate];

    const checklist = useMemo(() => {
        if (!activeGateRecord) return [];
        const items: Array<{ label: string; done: boolean }> = [
            {
                label: activeGateRecord.id === "G8" ? "生成分镜提示词包" : `执行 ${activeGateRecord.id}（${activeGateRecord.label}）生成产物`,
                done: Boolean(activeGateRecord.executed),
            },
        ];
        if (stepConfig.validationKind) {
            items.push({
                label: `确定性脚本校验通过（exit=0）`,
                done: activeGateRecord.validationPassed === true,
            });
        }
        return items;
    }, [activeGateRecord, stepConfig.validationKind]);

    const allChecklistDone = checklist.length > 0 && checklist.every((item) => item.done);

    const nextGateId = useMemo<GateId | null>(() => {
        if (!project) return null;
        const idx = GATE_ORDER.indexOf(selectedGate);
        for (let i = idx + 1; i < GATE_ORDER.length; i += 1) {
            const candidate = GATE_ORDER[i];
            if (project.gates[candidate].status === "SKIPPED") continue;
            return candidate;
        }
        return null;
    }, [project, selectedGate]);

    const canClickNextStep =
        activeGateRecord != null &&
        activeGateRecord.status !== "LOCKED" &&
        activeGateRecord.status !== "SKIPPED" &&
        activeGateRecord.status !== "ESCALATED" &&
        allChecklistDone;

    const [conflict, setConflict] = useState<{ id: string; source: string } | null>(null);
    const handleOpenD3Canvas = useCallback(async (replace?: typeof conflict, reviewOnly = false) => {
        if (!project || openingCanvas) return;
        setOpeningCanvas(true);
        setMessage(null);
        try {
            const store = useCanvasStore.getState();
            if (!store.hydrated) {
                await store.load();
            }

            // Collect generated D3 lens pack prompt files for the active track, falling back to legacy flat layout
            const trackDir = d3Track === "S" ? "轨道S-Seedance" : "轨道J-长包";
            const trackPattern = new RegExp(`^08-AI制作衔接/${trackDir}/镜头\\d+-[^/]+/视频生成提示词\\.md$`);
            const legacyPattern = /^08-AI制作衔接\/镜头\d+-[^/]+\/视频生成提示词\.md$/;
            const matchedTrackFiles = files.filter((f) => trackPattern.test(f.path));
            const packFiles = (matchedTrackFiles.length ? matchedTrackFiles : files.filter((f) => legacyPattern.test(f.path)))
                .sort((a, b) => {
                    const numA = Number(a.path.match(/镜头(\d+)-/)?.[1] ?? 0);
                    const numB = Number(b.path.match(/镜头(\d+)-/)?.[1] ?? 0);
                    return numA - numB;
                });

            const loadedPacks: Array<{ path: string; packName: string; content: string; digest: string }> = [];
            for (const pf of packFiles) {
                const segments = pf.path.split("/");
                const packName = segments[segments.length - 2];
                const res = await readDramaFile(project.id, pf.path);
                const content = res.file.content.trim();
                if (!content) throw new Error(`${packName} 提示词为空，请重新校验。`);
                loadedPacks.push({ path: pf.path, packName, content, digest: await sha256(new TextEncoder().encode(content).buffer) });
            }
            if (!loadedPacks.length) {
                throw new Error("当前轨道没有完整可读的镜头包，请先运行 G8 并校验。");
            }

            const firstStyleMatch = loadedPacks[0].content.match(/#\s*02｜视觉风格\s*\n([\s\S]*?)(?=\n#\s*03|$)/);
            const visualStyle = firstStyleMatch?.[1]?.trim() || "9:16 竖屏电影质感，写实影视布光，浅景深";

            let fullScript = "";
            try {
                const scriptRes = await readDramaFile(project.id, "04-剧本正文/剧本正文.md");
                fullScript = scriptRes.file.content.trim();
            } catch {
                fullScript = "";
            }
            const episodeScriptMap = new Map<number, string>();
            if (fullScript) {
                const epMatches = [...fullScript.matchAll(/(?:^|\n)(?:#+\s*)?第\s*(\d+)\s*集[^\n]*/g)];
                if (epMatches.length > 0) {
                    for (let i = 0; i < epMatches.length; i += 1) {
                        const start = epMatches[i].index ?? 0;
                        const end = i + 1 < epMatches.length ? (epMatches[i + 1].index ?? fullScript.length) : fullScript.length;
                        const epNum = Number(epMatches[i][1]) || i + 1;
                        episodeScriptMap.set(epNum, fullScript.slice(start, end).trim());
                    }
                } else {
                    episodeScriptMap.set(1, fullScript);
                }
            }

            const duration = loadedPacks[0].packName.endsWith("-30秒") ? 30 : 15;
            const packsPerEp = (project.tier === "2min" ? 120 : 60) / duration;
            const assets = collectReferences(loadedPacks, episodeScriptMap, packsPerEp, project.references?.[d3Track]);
            if (reviewOnly) {
                setReview(assets);
                return;
            }

            const canvasTitle = `【短剧】${project.name} · D3-4 · ${d3Track}`;
            const canvases = useCanvasStore.getState().projects;
            const legacy = canvases.find(item => item.id === project.d3CanvasId);
            const oldTrack = legacy?.nodes.find(n => n.metadata?.dramaRole === "episode-script")?.metadata?.dramaTrack;
            if (project.d3CanvasId && !oldTrack) throw new Error("请先恢复原画布并核对轨道");
            const bound = project.d3Canvases?.[d3Track] ?? (oldTrack === d3Track ? legacy?.id : undefined);
            const existing = canvases.find(item => item.id === bound);
            if (bound && !existing) throw new Error("关联画布未加载或已删除，请恢复后重试");
            const selected = loadedPacks.findIndex(pack => pack.path === selectedFile);
            const visit = (id: string) => navigate(`/canvas/${id}` + (selected < 0 ? "" : "?shot=" + encodeURIComponent(selectedFile)));
            const source = await sha256(new TextEncoder().encode(JSON.stringify([
                d3Track, fullScript, assets.rows, loadedPacks.map(pack => [pack.packName, pack.digest]),
            ])).buffer);
            if (existing &&
                (replace?.id !== existing.id || replace.source !== source)) {
                const unchanged = existing.nodes.every(n => {
                    const meta = n.metadata;
                    if (meta?.dramaRole === "episode-script") {
                        if (meta.dramaTrack !== d3Track) return false;
                        if (meta.dramaImportDigest) return meta.dramaImportDigest === source;
                        const original = episodeScriptMap.get(Number(meta.dramaEpisode));
                        return !original || original === meta.content;
                    }
                    const key = /^drama-d3-prompt-(\d+)$/.exec(n.id);
                    return !key || meta?.dramaSourceDigest === loadedPacks[Number(key[1]) - 1]?.digest;
                });
                if (!unchanged) {
                    setConflict({ id: existing.id, source });
                    return;
                }
                visit(existing.id);
                return;
            }
            const existingById = new Map((existing?.nodes ?? []).map((n) => [n.id, n]));

            // Column X coordinates: Col 1 Assets -> Col 2 Episode Scripts -> Col 3 Storyboard Prompts -> Col 4 Videos
            const COL_ASSET_X = 60;
            const COL_SCRIPT_X = 420;
            const COL_PROMPT_X = 880;
            const COL_VIDEO_X = 1340;
            const TOP_Y = 60;
            const ASSET_W = 280;
            const ASSET_H = 240;
            const ASSET_GAP = 50;
            const SCRIPT_W = 380;
            const PROMPT_W = 380;
            const VIDEO_W = 320;
            const ROW_H = 360;
            const ROW_GAP = 60;

            const nodes: Array<{
                id: string;
                type: CanvasNodeType;
                title: string;
                position: { x: number; y: number };
                width: number;
                height: number;
                metadata: Record<string, unknown>;
            }> = [];

            const assetNodeIds: string[] = [];
            let assetIdx = 0;
            for (const { file: assetFile, prompt: assetDesc } of assets.rows) {
                const nodeId = "drama-asset-" + encodeURIComponent(assetFile);
                const prev = existingById.get(nodeId) ?? existing?.nodes.find(n =>
                    n.id.startsWith("drama-asset-") && n.title === "资产图：@" + assetFile);
                assetNodeIds.push(nodeId);
                nodes.push({
                    id: nodeId,
                    type: CanvasNodeType.Image,
                    title: `资产图：@${assetFile}`,
                    position: { x: COL_ASSET_X, y: TOP_Y + assetIdx * (ASSET_H + ASSET_GAP) },
                    width: prev?.width ?? ASSET_W,
                    height: prev?.height ?? ASSET_H,
                    metadata: {
                        status: "idle",
                        ...prev?.metadata,
                        dramaAssetFile: assetFile,
                        prompt: `【${assetDesc} / 9:16 竖屏设定图】${project.name}（${project.genre}）。${visualStyle}`,
                        size: "9:16",
                    },
                });
                assetIdx += 1;
            }

            const connections: Array<{ id: string; fromNodeId: string; toNodeId: string }> = [];
            const createdScriptEpisodes = new Set<number>();

            loadedPacks.forEach((pack, index) => {
                const epNum = Math.floor(index / packsPerEp) + 1;
                const shotInEp = (index % packsPerEp) + 1;
                const shotLabel = `镜头${epNum}-${shotInEp}`;
                const y = TOP_Y + index * (ROW_H + ROW_GAP);
                const scriptNodeId = `drama-d3-script-${epNum}`;
                const promptNodeId = `drama-d3-prompt-${index + 1}`;
                const videoNodeId = `drama-d3-video-${index + 1}`;
                const prevScript = existingById.get(scriptNodeId);
                const previous = existingById.get(promptNodeId)?.metadata;
                const prevVideo = previous?.dramaSourceDigest === pack.digest && previous.content === pack.content
                    ? existingById.get(videoNodeId) : undefined;

                // Column 2: Episode Script Source Node (one per episode, linked only to its storyboard prompts)
                if (!createdScriptEpisodes.has(epNum)) {
                    createdScriptEpisodes.add(epNum);
                    const epScriptContent =
                        episodeScriptMap.get(epNum) ||
                        (typeof prevScript?.metadata?.content === "string" ? prevScript.metadata.content : "") ||
                        `# 第 ${epNum} 集剧本原文\n\n（未找到第 ${epNum} 集正文，可双击补充或修改后点击下方「重推分镜」）`;
                    nodes.push({
                        id: scriptNodeId,
                        type: CanvasNodeType.Text,
                        title: `第${epNum}集 · 剧本原文`,
                        position: { x: COL_SCRIPT_X, y },
                        width: prevScript?.width ?? SCRIPT_W,
                        height: prevScript?.height ?? ROW_H,
                        metadata: {
                            status: "success",
                            content: epScriptContent,
                            dramaRole: "episode-script",
                            dramaProjectId: project.id,
                            dramaShotDuration: duration,
                            dramaImportDigest: source,
                            dramaEpisode: epNum,
                            dramaTrack: d3Track,
                        },
                    });
                }

                // Column 3: Storyboard Prompt Card
                nodes.push({
                    id: promptNodeId,
                    type: CanvasNodeType.Text,
                    title: `${shotLabel} · 分镜提示词`,
                    position: { x: COL_PROMPT_X, y },
                    width: PROMPT_W,
                    height: ROW_H,
                    metadata: {
                        status: "success",
                        content: pack.content,
                        dramaSourceDigest: pack.digest,
                        dramaRole: "storyboard-prompt",
                        dramaPackPath: pack.path,
                        dramaEpisode: epNum,
                        dramaTrack: d3Track,
                    },
                });

                // Column 4: Video Generation Node (aligned on the same row as its prompt)
                nodes.push({
                    id: videoNodeId,
                    type: CanvasNodeType.Video,
                    title: `${shotLabel} · 视频`,
                    position: { x: COL_VIDEO_X, y },
                    width: prevVideo?.width ?? VIDEO_W,
                    height: prevVideo?.height ?? ROW_H,
                    metadata: {
                        status: "idle",
                        prompt: `严格按连线的 D3 分镜提示词与角色、场景参考图生成 ${shotLabel}（${pack.packName}）的连贯视频。`,
                        ...prevVideo?.metadata,
                        seconds: String(duration),
                    },
                });

                // Script connects ONLY to storyboard prompt nodes
                connections.push({
                    id: `conn-script-${epNum}-prompt-${index + 1}`,
                    fromNodeId: scriptNodeId,
                    toNodeId: promptNodeId,
                });

                for (let aIdx = 0; aIdx < assetNodeIds.length; aIdx += 1) {
                    if (!referencesShot(assets.rows[aIdx], assets.shots[index])) continue;
                    connections.push({
                        id: `conn-asset-${aIdx + 1}-video-${index + 1}`,
                        fromNodeId: assetNodeIds[aIdx],
                        toNodeId: videoNodeId,
                    });
                }
                connections.push({
                    id: `conn-prompt-video-${index + 1}`,
                    fromNodeId: promptNodeId,
                    toNodeId: videoNodeId,
                });
            });

            const newCanvasId = useCanvasStore.getState().importProject({
                title: canvasTitle,
                nodes,
                connections,
            });

            await useCanvasStore.getState().flush(newCanvasId);
            setProject((await bindD3Canvas(project.id, newCanvasId, d3Track, bound ?? null)).project);
            visit(newCanvasId);
        } catch (err) {
            setMessage({ type: "err", text: err instanceof Error ? err.message : "自动创建画布项目失败" });
        } finally {
            setOpeningCanvas(false);
        }
    }, [d3Track, files, navigate, openingCanvas, project, selectedFile]);

    const handleNextStep = async () => {
        if (blocked()) return;
        if (!activeGateRecord || !canClickNextStep) return;
        if (activeGateRecord.status === "IN_PROGRESS" || activeGateRecord.status === "RECYCLE") {
            await handleGateAction("go");
            return;
        }
        if (nextGateId) {
            handleSelectGate(nextGateId);
            return;
        }
        await handleOpenD3Canvas();
    };

    const showD3HeaderControls = project?.d3Enabled && project.gates.G7B.status === "GO" && project.gates.G8.status !== "ESCALATED";
    const trackRoot = d3TrackSubDir(d3Track);
    const packRoot = files.some(file => file.path.startsWith(`${trackRoot}/镜头`)) ? trackRoot : "08-AI制作衔接";
    const activePlaceholderCount = files.filter(file => file.isPlaceholder && file.path.startsWith(`${packRoot}/镜头`)).length;
    const showValidationReportForGate =
        project?.lastValidation != null &&
        stepConfig.validationKind != null &&
        project.lastValidation.kind === stepConfig.validationKind;
    const parsedValidation = useMemo(
        () => parseValidationIssues(project?.lastValidation?.report),
        [project?.lastValidation?.report],
    );

    if (deskOpen && project) {
        const leave = (gate: GateId, details = false) => {
            setInitialEpisode(undefined);
            setAdvanced(details);
            setDeskOpen(false);
            setMessage(null);
            void loadProject(gate);
        };
        return <ScriptDesk key={projectId} id={projectId} models={textModels} model={selectedModel}
            initialEpisode={initialEpisode} select={setSelectedModelKey} close={() => leave("G4", true)} visit={leave} />;
    }

    if (loading) {
        return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">正在载入工作台...</div>;
    }

    if (!project) {
        return (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
                <p>未能加载短剧项目</p>
                <button
                    type="button"
                    onClick={() => !blocked() && navigate("/drama")}
                    className="rounded-md border border-border px-3 py-1.5 text-foreground hover:bg-accent"
                >
                    返回短剧大厅
                </button>
            </div>
        );
    }

    return (
        <div className="flex h-full w-full flex-col overflow-hidden bg-background">
            {review && <AssetReview data={review} project={project} model={selectedModel} track={d3Track} close={() => setReview(undefined)}
                saved={updated => {
                    setProject(updated);
                    setReview(undefined);
                    setMessage({ type: "ok", text: "已保存参考资产，现有画布与镜头包未改动。" });
                }} />}
            <CanvasDialog title="请确认分镜导入方式" open={!!conflict} onClose={() => setConflict(null)}>
                <p className="text-sm">镜头包、正文或参考资产发生变化。新建画布会切换本轨道的关联。旧画布保留在画布历史中，原有局部改写、排序和锁定不会迁移。</p>
                <div className="mt-4 flex justify-end gap-3 text-sm">
                    <button onClick={() => setConflict(null)}>取消</button>
                    <button onClick={() => conflict && navigate(`/canvas/${conflict.id}`)}>打开原画布</button>
                    <button className="text-destructive" onClick={() => {
                        setConflict(null);
                        void handleOpenD3Canvas(conflict);
                    }}>新建画布并关联轨道 {d3Track}</button>
                </div>
            </CanvasDialog>
            {(runningGateStep || autofixing || extracting) && <GenerationControl id={projectId} />}
            {/* 顶部项目头与门禁进度条 */}
            <div className="flex max-h-[40%] shrink-0 flex-col gap-3 overflow-auto border-b border-border bg-card/60 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <button
                            type="button"
                            onClick={() => !blocked() && navigate("/drama")}
                            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                        >
                            <ArrowLeft className="h-3.5 w-3.5" />
                            <span>大厅</span>
                        </button>
                        <button className="rounded-md border px-3 py-1 text-xs hover:bg-accent"
                            disabled={working || dirty} onClick={() => {
                                if (advanced && selectedGate === "G4") setDeskOpen(true);
                                setAdvanced(!advanced);
                            }}>{advanced ? "返回工作台" : "高级流程"}</button>
                        <button
                            type="button"
                            onClick={() => !blocked() && navigate("/assets")}
                            className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                            <span>我的资产</span>
                        </button>
                        <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-sm font-semibold text-foreground">{project.name}</h1>
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                {SOURCE_MODE_LABELS[project.sourceMode]} · {project.tier}
                            </span>
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                题材：{project.genre}
                            </span>
                            {project.upstreamReadOnly && (
                                <span className="inline-flex items-center gap-1 rounded bg-blue-500/15 px-1.5 py-0.5 text-[11px] text-blue-600 dark:text-blue-400">
                                    <Lock className="h-3 w-3" />
                                    01-07 上游只读锁
                                </span>
                            )}
                        </div>
                    </div>

                    {showD3HeaderControls && (
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => void handleToggleSpendAuth()}
                                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium ${
                                    project.d3SpendAuthorized
                                        ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                        : "border-border bg-background text-muted-foreground hover:bg-accent"
                                }`}
                            >
                                {project.d3SpendAuthorized ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                                <span>{project.d3SpendAuthorized ? "D3 消费已授权" : "D3 消费已锁定"}</span>
                            </button>
                            <button disabled={dirty || working || !project.gates.G8.validationPassed}
                                className="rounded border px-3 py-1 text-xs disabled:opacity-50"
                                onClick={() => void handleOpenD3Canvas(undefined, true)}>参考资产</button>
                            <button
                                type="button"
                                disabled={dirty || working || !project.gates.G8.validationPassed}
                                onClick={() => void handleOpenD3Canvas()}
                                className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                            >
                                <Maximize2 className="h-3.5 w-3.5" />
                                <span>{openingCanvas ? "正在初始化画布..." : "进入无限画布 (D3-4)"}</span>
                            </button>
                        </div>
                    )}
                </div>

                {!advanced ? <StudioNav project={project} disabled={working || dirty}
                    selected={selectedGate} visit={handleSelectGate} /> : (
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-10">
                    {GATE_ORDER.map((gid) => {
                        const rec = project.gates[gid];
                        const completed = isGateCompleted(rec);
                        return (
                            <button
                                key={gid}
                                type="button"
                                onClick={() => handleSelectGate(gid)}
                                className={`flex flex-col rounded-md border px-2 py-1.5 text-left transition ${gateBadgeStyle(
                                    rec,
                                    selectedGate === gid,
                                )}`}
                            >
                                <div className="flex items-center justify-between text-[11px] font-semibold">
                                    <span className="inline-flex items-center gap-1">
                                        {completed && <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />}
                                        <span>{gid}</span>
                                    </span>
                                    <span className="text-[10px] opacity-85">{gateStatusText(rec)}</span>
                                </div>
                                <div className="mt-0.5 truncate text-[10px] opacity-85">{rec.label}</div>
                            </button>
                        );
                    })}
                </div>
                )}
                {!advanced && (["G1", "G1A", "G7B", "G8"] as GateId[]).includes(selectedGate) && (
                    <div className="flex gap-2 text-xs">
                        {GATE_ORDER.filter(g => (selectedGate.startsWith("G1") ? g.startsWith("G1") : g === "G7B" || g === "G8")
                            && project.gates[g].status !== "SKIPPED").map(g =>
                            <button key={g} disabled={working || dirty} onClick={() => handleSelectGate(g)}
                                className={"rounded px-3 py-1 " + (g === selectedGate ? "bg-primary text-primary-foreground" : "hover:bg-accent")}>
                                {project.gates[g].label}
                            </button>)}
                    </div>
                )}

                {message && (
                    <div
                        className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-xs ${
                            message.type === "ok"
                                ? "border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                : "border border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300"
                        }`}
                    >
                        {message.type === "ok" ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>{message.text}</span>
                    </div>
                )}
            </div>

            {/* 三栏工作区：左目录树 / 中 Markdown 单正本 / 右当前步骤专属操作 */}
            <div className="grid min-h-0 flex-1 grid-cols-1 overflow-auto max-lg:grid-rows-[16rem_repeat(2,max(16rem,100%))] lg:grid-cols-[208px_minmax(0,1fr)_336px]">
                <aside className="flex min-h-0 flex-col border-r border-border bg-card/30">
                    <div className="border-b border-border px-3 py-2 text-xs font-medium text-muted-foreground">
                        {advanced ? "项目单正本" : "项目资料与交付文件"} ({files.length})
                    </div>
                    <div className="flex-1 overflow-y-auto p-2">
                        {files.map((item) => (
                            <button
                                key={item.path}
                                type="button"
                                title={item.path}
                                disabled={item.isPlaceholder}
                                onClick={() => { if (!blocked()) void openFile(item.path); }}
                                className={`mb-1 flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs ${
                                    selectedFile === item.path
                                        ? "bg-accent font-medium text-foreground"
                                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                                }`}
                            >
                                <span className="flex min-w-0 items-center gap-1.5">
                                    <FileText className="h-3.5 w-3.5 shrink-0" />
                                    <span className="truncate">{item.path}</span>
                                </span>
                                {item.isPlaceholder && <span className="shrink-0 text-muted-foreground">占位图</span>}
                                {item.readOnly && <Lock className="h-3 w-3 shrink-0 text-blue-500" />}
                            </button>
                        ))}
                    </div>
                </aside>

                <main className="flex min-h-0 flex-col border-r border-border">
                    {!advanced && selectedGate === "G4" && <button className="bg-primary p-2 text-sm text-primary-foreground" disabled={working || dirty} onClick={() => setDeskOpen(true)}>返回分集编辑</button>}
                    {!advanced && <div className="space-y-1 border-b bg-muted/20 px-4 py-3">
                        <h2 className="font-semibold">{activeGateRecord?.label}</h2>
                        <p className="text-xs leading-5 text-muted-foreground">
                            {selectedGate === "G1" ? [SOURCE_MODE_LABELS[project.sourceMode], project.genre, project.logline].filter(Boolean).join(" · ") : stepConfig.desc}
                        </p>
                        {!selectedFile && <p className="text-xs text-muted-foreground">
                            {activeGateRecord?.status === "LOCKED" ? "请先完成前置阶段" : "本阶段暂无文件，可在阶段操作区生成或从左侧选择已有资料。"}
                        </p>}
                    </div>}
                    <div className="flex items-center justify-between border-b border-border px-4 py-2">
                        <div className="flex items-center gap-2 text-xs text-foreground">
                            <span className="font-medium">{selectedFile || "请选择左侧文件"}</span>
                            {dirty && <button className="text-amber-600" onClick={() => {
                                if (window.confirm("放弃未保存修改并重新读取文件？")) void openFile(selectedFile);
                            }}>未保存 · 放弃修改</button>}
                            {selectedFile && fileReadOnly && (
                                <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[11px] text-blue-600 dark:text-blue-400">
                                    只读
                                </span>
                            )}
                        </div>
                        <button
                            type="button"
                            disabled={!selectedFile || fileReadOnly || !dirty || working}
                            onClick={() => void handleSaveFile()}
                            className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
                        >
                            <Save className="h-3.5 w-3.5" />
                            <span>{saving ? "保存中..." : "保存"}</span>
                        </button>
                    </div>
                    <StageEditor key={selectedGate + ":" + selectedFile + ":" + advanced + ":" + fileRevision}
                        gate={!advanced && selectedFile === stepConfig.primaryFiles[0] ? selectedGate : "G1"}
                        text={editorContent} readOnly={!selectedFile || fileReadOnly || working}
                        change={value => {
                            setEditorContent(value);
                            requestId.current++;
                            setDirty(true);
                        }}
                        blocked={dirty || working}
                        choose={project.direction ? undefined : setDirection}
                        direction={project.direction || direction}
                        write={n => handleSelectGate("G4", n)} />
                </main>

                {/* 右侧：仅显示当前选中步骤所需操作 */}
                <aside className="flex min-h-0 flex-col gap-3.5 overflow-y-auto bg-card/20 p-4">
                    {activeGateRecord && (
                        <section className="rounded-lg border border-border bg-card p-3.5">
                            <div className="flex items-center justify-between">
                                <h2 className="text-xs font-semibold text-foreground">
                                    {activeGateRecord.id} · {activeGateRecord.label}
                                </h2>
                                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                    {activeGateRecord.phase} · {activeGateRecord.status}
                                </span>
                            </div>

                            {selectedGate === "G8" && (
                                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                                    G8 只校验提示词包。请在画布中确认图片和视频是否已生成。
                                    {activePlaceholderCount > 0 && `当前镜头包中有 ${activePlaceholderCount} 个占位图文件。`}
                                </p>
                            )}

                            {project.direction && <p className="mt-2 text-xs">已锁定方向 · {project.direction}</p>}
                            {selectedGate === "G2" && !project.direction && <label className="mt-3 grid gap-2 text-xs">
                                放行时锁定创作方向
                                <select className="rounded border bg-background p-2" value={["", "方向 A", "方向 B"].includes(direction) ? direction : "融合"} onChange={e => setDirection(e.target.value)}>
                                    <option value="">请选择方向</option><option>方向 A</option><option>方向 B</option><option>融合</option>
                                </select>
                                <input className="rounded border bg-background p-2" placeholder="也可填写融合或自定义要求" value={direction} onChange={e => setDirection(e.target.value)} />
                            </label>}
                            {selectedGate === "G4" && project.tier === "2min" && !project.specialApprover &&
                                <label className="mt-3 grid gap-2 text-xs">专项审批 v1 · 全剧每集 120 秒，8 × 15 秒或 4 × 30 秒。填写审批人并执行即确认批准。
                                    <input className="rounded border bg-background p-2" placeholder="审批人" value={approver} onChange={e => setApprover(e.target.value)} />
                                </label>}
                            {selectedFile === `修订草稿/${selectedGate}.md` && activeGateRecord.status !== "GO" &&
                                <button className="mt-3 rounded border p-2 text-xs" disabled={dirty || working} onClick={() => void handleRunGateStep(true)}>重新校验并采用草稿（备份原稿）</button>}
                            {selectedGate === "G3" && activeGateRecord.status !== "LOCKED" && (
                                <label className="mt-3 flex items-center gap-2 text-xs">
                                    目标集数（至少 3 集）
                                    <input
                                        type="number"
                                        min={3}
                                        value={episodeCount}
                                        onChange={(event) => setEpisodeCount(event.target.value)}
                                        className="w-20 rounded border border-border bg-background px-2 py-1"
                                    />
                                </label>
                            )}
                            {/* 仅在需要模型的步骤展示文本模型选择器 */}
                            {(stepConfig.needsModel || selectedGate === "G8") && (
                                <div className="mt-3">
                                    {textModels.length > 0 ? (
                                        <select
                                            value={selectedModelKey}
                                            onChange={(e) => setSelectedModelKey(e.target.value)}
                                            className="w-full rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                                        >
                                            {textModels.map((m) => {
                                                const key = `${m.groupId}::${m.model}::${m.scriptId}`;
                                                return (
                                                    <option key={key} value={key}>
                                                        模型：{m.channelName} / {m.model}
                                                    </option>
                                                );
                                            })}
                                        </select>
                                    ) : (
                                        <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300">
                                            请先在右上角「设置 → 渠道」添加一个文本模型。
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* 仅 G1 显示发剧本提炼入口 */}
                            {selectedGate === "G1" && activeGateRecord.status !== "GO" && (
                                <div className="mt-3 rounded-md border border-border bg-background/60 p-2.5">
                                    <div className="flex items-center justify-between">
                                        <span className="text-[11px] font-medium text-foreground">导入剧本并提炼题材梗概</span>
                                        <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-accent">
                                            <Upload className="h-3 w-3" />
                                            <span>上传 .txt/.md</span>
                                            <input
                                                type="file"
                                                accept=".txt,.md,.markdown,text/plain,text/markdown"
                                                onChange={(e) => void handleUploadScriptForExtract(e)}
                                                className="hidden"
                                            />
                                        </label>
                                    </div>
                                    <textarea
                                        rows={2}
                                        value={extractInput}
                                        onChange={(e) => setExtractInput(e.target.value)}
                                        placeholder="粘贴原文（留空自动读取 00-原始源文本.md）..."
                                        className="mt-2 w-full resize-none rounded border border-border bg-background px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
                                    />
                                    <button
                                        type="button"
                                        disabled={extracting || !selectedModel}
                                        onClick={() => void handleExtractSummary()}
                                        className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-40"
                                    >
                                        <Sparkles className="h-3.5 w-3.5" />
                                        <span>{extracting ? "AI 提炼中..." : "AI 提炼题材与梗概"}</span>
                                    </button>
                                </div>
                            )}

                            {/* G7B / G8 单个分镜时长选择 */}
                            {(selectedGate === "G7B" || selectedGate === "G8") && activeGateRecord.status !== "LOCKED" && (
                                <div className="mt-3 flex items-center gap-2 text-xs">
                                    <span className="text-muted-foreground">单分镜时长</span>
                                    <select
                                        value={selectedGate === "G8" ? project.d3ShotDuration ?? d3ShotDuration : d3ShotDuration}
                                        disabled={selectedGate === "G8" && Boolean(project.d3ShotDuration)}
                                        onChange={(e) => setD3ShotDuration(Number(e.target.value) === 30 ? 30 : 15)}
                                        className="flex-1 rounded border border-border bg-background px-2 py-1 text-xs"
                                    >
                                        <option value={15}>15 秒 / 分镜（每集 {project.tier === "2min" ? 8 : 4} 个分镜）</option>
                                        <option value={30}>30 秒 / 分镜（每集 {project.tier === "2min" ? 4 : 2} 个分镜）</option>
                                    </select>
                                </div>
                            )}

                            {/* G8 轨道选择与真实媒体版本追踪 */}
                            {selectedGate === "G8" && activeGateRecord.status !== "LOCKED" && (
                                <div className="mt-3 flex flex-col gap-2 text-xs">
                                    <div className="flex items-center gap-2">
                                        <span className="text-muted-foreground">制作轨道</span>
                                        <select
                                            disabled={dirty || working}
                                            value={d3Track}
                                            onChange={(e) => {
                                                const nextTrack = e.target.value as "J" | "S";
                                                setBusyGate(true);
                                                void updateD3Track(project.id, nextTrack)
                                                    .then((res) => {
                                                        setD3Track(nextTrack);
                                                        setProject(res.project);
                                                        focusGateFile("G8", files, nextTrack);
                                                    })
                                                    .catch((error) => setMessage({ type: "err", text: error.message }))
                                                    .finally(() => setBusyGate(false));
                                            }}
                                            className="flex-1 rounded border border-border bg-background px-2 py-1 text-xs"
                                        >
                                            <option value="J">轨道 J（即梦 / LibTV）</option>
                                            <option value="S">轨道 S（Seedance 2.0）</option>
                                        </select>
                                    </div>
                                    {(project.mediaAssets?.length ?? 0) > 0 && (
                                        <div className="rounded-md border border-border bg-muted/30 p-2">
                                            <div className="mb-1 text-[11px] font-medium text-muted-foreground">
                                                媒体资产版本（{project.mediaAssets!.length}）
                                            </div>
                                            <div className="flex flex-col gap-1">
                                                {project.mediaAssets!.map((asset) => (
                                                    <div key={asset.id} className="flex items-center justify-between gap-2 text-[11px]">
                                                        <span className="truncate text-foreground">
                                                            {asset.name} · 轨 {asset.track}
                                                        </span>
                                                        <span className={asset.isPlaceholder ? "shrink-0 text-amber-600 dark:text-amber-400" : "shrink-0 text-emerald-600 dark:text-emerald-400"}>
                                                            {asset.currentVersion}（{asset.isPlaceholder ? "占位图" : "真实媒体"}）
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* 本步骤核心执行按钮 */}
                            {activeGateRecord.status === "LOCKED" ? (
                                <div className="mt-3 rounded-md border border-border bg-muted/40 p-2.5 text-xs text-muted-foreground">
                                    {selectedGate === "G8" && project.gates.G7B.status === "GO" ? (
                                        <div className="flex flex-col gap-2">
                                            <span>G7B 已放行，启动 G8 后将锁定 01-07 为物理只读并开启 D3 制作。</span>
                                            <button
                                                type="button"
                                                disabled={busyGate}
                                                onClick={() => void handleGateAction("start")}
                                                className="inline-flex items-center justify-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
                                            >
                                                <Play className="h-3.5 w-3.5" />
                                                <span>启动 D3 制作阶段 (G8)</span>
                                            </button>
                                        </div>
                                    ) : (
                                        <span>前置门禁尚未放行，当前步骤已硬锁。请先完成前置步骤。</span>
                                    )}
                                </div>
                            ) : activeGateRecord.status === "SKIPPED" ? (
                                <div className="mt-3 rounded-md border border-border bg-muted/40 p-2.5 text-xs text-muted-foreground">
                                    原创立项项目无需执行 G1A 拆书，已自动跳过。
                                </div>
                            ) : activeGateRecord.status === "ESCALATED" ? (
                                <div className="mt-3 flex flex-col gap-2 rounded-md border border-red-500/40 bg-red-500/5 p-2.5">
                                    <div className="text-xs font-medium text-red-600 dark:text-red-400">
                                        已触发双轨升级冻结（ESCALATED），需人工审批解冻
                                    </div>
                                    <input
                                        type="text"
                                        value={unfreezeApprover}
                                        onChange={(e) => setUnfreezeApprover(e.target.value)}
                                        placeholder="审批人"
                                        className="rounded border border-border bg-background px-2 py-1 text-xs"
                                    />
                                    <input
                                        type="text"
                                        value={recycleReason}
                                        onChange={(e) => setRecycleReason(e.target.value)}
                                        placeholder="填写解冻说明..."
                                        className="rounded border border-border bg-background px-2 py-1 text-xs"
                                    />
                                    <button
                                        type="button"
                                        disabled={busyGate || !recycleReason.trim() || !unfreezeApprover.trim()}
                                        onClick={() => void handleGateAction("unfreeze")}
                                        className="inline-flex items-center justify-center gap-1 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                                    >
                                        <Unlock className="h-3.5 w-3.5" />
                                        <span>人工审批解冻</span>
                                    </button>
                                </div>
                            ) : (
                                <>
                                    <div className="mt-3 rounded-md border border-primary/30 bg-primary/5 p-2.5">
                                        <p className="text-[11px] text-muted-foreground">{stepConfig.desc}</p>
                                        <button
                                            type="button"
                                            disabled={working || dirty || activeGateRecord.status === "GO" || (stepConfig.needsModel && !selectedModel)}
                                            onClick={() => void handleRunGateStep()}
                                            className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
                                        >
                                            <Sparkles className="h-3.5 w-3.5" />
                                            <span>{runningGateStep ? `正在执行 ${selectedGate}...` : stepConfig.button}</span>
                                        </button>

                                        {stepConfig.validationKind && (activeGateRecord.executed || (selectedGate === "G8" && firstPromptPath(files, d3Track))) && (
                                            <div className="mt-2 flex flex-col gap-1.5">
                                                <button
                                                    type="button"
                                                    disabled={validating}
                                                    onClick={() => void handleRunValidation(stepConfig.validationKind!)}
                                                    className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-xs text-foreground hover:bg-accent disabled:opacity-40"
                                                >
                                                    {validating ? "校验中..." : stepConfig.validationLabel}
                                                </button>
                                                {stepConfig.supportsAutofix &&
                                                    (activeGateRecord.executed || (selectedGate === "G6" && project.lastValidation?.targetPath === "修订草稿/G6.md")) &&
                                                    !project.lastValidation?.passed &&
                                                    activeGateRecord.validationPassed === false && (
                                                        <button
                                                            type="button"
                                                            disabled={autofixing || !selectedModel}
                                                            onClick={() => void handleAutofix()}
                                                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-40"
                                                        >
                                                            <Wrench className="h-3.5 w-3.5" />
                                                            <span>
                                                                {autofixing ? "AI 正在按校验报告返修..." : "按校验报告 AI 一键自动返修"}
                                                            </span>
                                                        </button>
                                                    )}
                                            </div>
                                        )}
                                    </div>

                                    {/* 本步骤准出清单（全部完成后才能放行进入下一步） */}
                                    <div className="mt-3 rounded-md border border-border bg-background/60 p-2.5">
                                        <div className="text-[11px] font-medium text-foreground">进入下一步前必完成项</div>
                                        <div className="mt-1.5 flex flex-col gap-1.5">
                                            {checklist.map((item) => (
                                                <div key={item.label} className="flex items-center gap-1.5 text-[11px]">
                                                    {item.done ? (
                                                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                                                    ) : (
                                                        <Circle className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
                                                    )}
                                                    <span className={item.done ? "text-foreground" : "text-muted-foreground"}>
                                                        {item.label}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>

                                        <button
                                            type="button"
                                            disabled={!canClickNextStep || busyGate || runningGateStep || autofixing}
                                            onClick={() => void handleNextStep()}
                                            className={`mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium transition ${
                                                canClickNextStep
                                                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                                                    : "cursor-not-allowed border border-border bg-muted text-muted-foreground opacity-60"
                                            }`}
                                        >
                                            <span>
                                                {nextGateId
                                                    ? canClickNextStep
                                                        ? `下一步：进入 ${nextGateId}（${project.gates[nextGateId].label}）`
                                                        : `下一步（请先完成上方全部必完成项）`
                                                    : canClickNextStep
                                                      ? "下一步：进入无限画布 (D3-4)"
                                                      : "下一步（请先完成本步骤校验）"}
                                            </span>
                                            <ArrowRight className="h-3.5 w-3.5" />
                                        </button>
                                    </div>

                                    {/* 折叠的退回返工区 */}
                                    <div className="mt-3 border-t border-border pt-2.5">
                                        <button
                                            type="button"
                                            onClick={() => setShowRecycleBox((v) => !v)}
                                            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                                        >
                                            <RotateCcw className="h-3 w-3" />
                                            <span>{showRecycleBox ? "收起退回选项" : "需要退回上游返工？"}</span>
                                        </button>
                                        {showRecycleBox && (
                                            <div className="mt-2 flex flex-col gap-2">
                                                <select
                                                    value={recycleTarget}
                                                    onChange={(e) => setRecycleTarget(e.target.value as GateId)}
                                                    className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
                                                >
                                                    {GATE_ORDER.filter(
                                                        (g) =>
                                                            GATE_ORDER.indexOf(g) <= GATE_ORDER.indexOf(selectedGate) &&
                                                            project.gates[g].status !== "SKIPPED",
                                                    ).map((g) => (
                                                        <option key={g} value={g}>
                                                            退回至 {g} · {project.gates[g].label}
                                                        </option>
                                                    ))}
                                                </select>
                                                <input
                                                    type="text"
                                                    value={recycleReason}
                                                    onChange={(e) => setRecycleReason(e.target.value)}
                                                    placeholder="填写退回原因..."
                                                    className="rounded border border-border bg-background px-2 py-1 text-xs"
                                                />
                                                <button
                                                    type="button"
                                                    disabled={busyGate || !recycleReason.trim()}
                                                    onClick={() => void handleGateAction("recycle")}
                                                    className="rounded-md border border-amber-500/60 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-700 hover:bg-amber-500/20 disabled:opacity-40 dark:text-amber-300"
                                                >
                                                    确认执行 Recycle 退回
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                </>
                            )}
                        </section>
                    )}

                    {project.recycleTickets.length > 0 && (
                        <details className="rounded-lg border border-border bg-card p-3 text-xs">
                            <summary className="cursor-pointer">
                                返工问题单 · {project.recycleTickets.filter((ticket) => ticket.status === "OPEN").length} 项待复验
                            </summary>
                            {project.recycleTickets.map((ticket) => (
                                <div key={ticket.id} className="mt-2 break-words border-t border-border pt-2">
                                    <p>{ticket.id} · {ticket.fromGate} → {ticket.targetGate} · {ticket.status === "OPEN" ? `待 ${ticket.fromGate} 复验` : ticket.status === "REVALIDATED" ? "已复验" : "历史记录"}</p>
                                    <p>{ticket.reason}</p>
                                    {ticket.approval && <p>解冻审批 · {ticket.approval.approver} · {ticket.approval.note}</p>}
                                </div>
                            ))}
                        </details>
                    )}

                    {/* 仅当当前步骤需要校验且已有对应报告时展示结构化可读结果 */}
                    {showValidationReportForGate && project.lastValidation && (
                        <section className="rounded-lg border border-border bg-card p-3.5 text-xs">
                            <div className="flex items-center justify-between gap-2">
                                <span className="flex items-center gap-1.5 font-medium text-foreground">
                                    {project.lastValidation.passed ? (
                                        <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-500" />
                                    ) : (
                                        <ShieldAlert className="h-4 w-4 shrink-0 text-red-500" />
                                    )}
                                    <span>校验结果</span>
                                    <span
                                        className={`rounded px-1.5 py-0.5 text-[10px] ${
                                            project.lastValidation.passed
                                                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                                : "bg-red-500/15 text-red-600 dark:text-red-400"
                                        }`}
                                    >
                                        {project.lastValidation.passed
                                            ? "通过 (exit=0)"
                                            : `拦截 ${parsedValidation.blocks.length} 项`}
                                    </span>
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setReportModalOpen(true)}
                                    className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                                >
                                    放大查看
                                </button>
                            </div>

                            {parsedValidation.blocks.length > 0 && (
                                <div className="mt-2.5 flex max-h-56 flex-col gap-1.5 overflow-y-auto pr-1">
                                    {parsedValidation.blocks.map((item, idx) => (
                                        <div
                                            key={`${item.rule}-${idx}`}
                                            className="rounded border border-red-500/30 bg-red-500/5 px-2.5 py-1.5 text-[11px] leading-4"
                                        >
                                            <div className="flex flex-wrap items-center gap-1.5 font-medium text-red-600 dark:text-red-400">
                                                <span>{item.rule}</span>
                                                {item.location && (
                                                    <span className="font-normal text-muted-foreground">
                                                        {item.location}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="mt-0.5 whitespace-pre-wrap break-words text-foreground">
                                                {item.detail}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {parsedValidation.warnings.length > 0 && (
                                <div className="mt-2.5 border-t border-border pt-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowWarnings((v) => !v)}
                                        className="text-[11px] text-amber-600 hover:underline dark:text-amber-400"
                                    >
                                        {showWarnings
                                            ? `收起警戒提示 (${parsedValidation.warnings.length})`
                                            : `查看警戒提示 (${parsedValidation.warnings.length} 条，不阻断放行)`}
                                    </button>
                                    {showWarnings && (
                                        <div className="mt-1.5 flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-1">
                                            {parsedValidation.warnings.map((item, idx) => (
                                                <div
                                                    key={`${item.rule}-w-${idx}`}
                                                    className="rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-[11px] leading-4"
                                                >
                                                    <span className="font-medium text-amber-600 dark:text-amber-400">
                                                        {item.rule}
                                                        {item.location ? ` (${item.location})` : ""}：
                                                    </span>
                                                    <span className="whitespace-pre-wrap break-words text-foreground">
                                                        {item.detail}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}

                            {parsedValidation.blocks.length === 0 && parsedValidation.warnings.length === 0 && (
                                <p className="mt-2 text-[11px] text-emerald-600 dark:text-emerald-400">
                                    {selectedGate === "G8" ? "提示词包未报告拦截或警告。" : "全部硬校验与警戒项均已通过，无异常问题。"}
                                </p>
                            )}
                        </section>
                    )}
                </aside>
            </div>
            <footer className="shrink-0 border-t bg-card px-4 py-2 text-xs">
                <div className="flex items-center justify-between">
                    <span role="status">{working ? "正在处理 · " + stepConfig.button : dirty ? "文件尚未保存" : "暂无运行任务"}</span>
                    <button aria-expanded={logOpen} onClick={() => setLogOpen(!logOpen)}>本次任务日志 ({events.length})</button>
                </div>
                {logOpen && <div className="max-h-32 overflow-auto">
                    {events.length ? events.map((line, i) => <p key={i}>{line}</p>) : "暂无记录"}
                </div>}
            </footer>
            {/* 完整校验报告放大弹窗 */}
            {reportModalOpen && project.lastValidation && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
                    <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-lg border border-border bg-popover text-popover-foreground shadow-xl">
                        <div className="flex items-center justify-between border-b border-border px-4 py-3">
                            <div className="flex items-center gap-2 text-sm font-semibold">
                                <span>完整校验报告：{project.lastValidation.command}</span>
                                <span
                                    className={`rounded px-1.5 py-0.5 text-xs ${
                                        project.lastValidation.passed
                                            ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                                            : "bg-red-500/15 text-red-600 dark:text-red-400"
                                    }`}
                                >
                                    exit={project.lastValidation.exitCode}
                                </span>
                            </div>
                            <button
                                type="button"
                                onClick={() => setReportModalOpen(false)}
                                className="rounded p-1 text-muted-foreground hover:bg-accent"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="flex-1 overflow-y-auto p-4">
                            {parsedValidation.blocks.length > 0 && (
                                <div className="mb-4">
                                    <h3 className="mb-2 text-xs font-semibold text-red-600 dark:text-red-400">
                                        硬拦截清单（必须修复，共 {parsedValidation.blocks.length} 条）
                                    </h3>
                                    <div className="flex flex-col gap-1.5">
                                        {parsedValidation.blocks.map((item, idx) => (
                                            <div
                                                key={`m-b-${idx}`}
                                                className="rounded border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs leading-5"
                                            >
                                                <span className="font-semibold text-red-600 dark:text-red-400">
                                                    [{item.rule}]
                                                </span>{" "}
                                                {item.location && (
                                                    <span className="text-muted-foreground">{item.location}：</span>
                                                )}
                                                <span className="whitespace-pre-wrap break-words text-foreground">
                                                    {item.detail}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                            {parsedValidation.warnings.length > 0 && (
                                <div className="mb-4">
                                    <h3 className="mb-2 text-xs font-semibold text-amber-600 dark:text-amber-400">
                                        警戒提示（共 {parsedValidation.warnings.length} 条）
                                    </h3>
                                    <div className="flex flex-col gap-1.5">
                                        {parsedValidation.warnings.map((item, idx) => (
                                            <div
                                                key={`m-w-${idx}`}
                                                className="rounded border border-amber-500/30 bg-amber-500/5 px-3 py-1.5 text-xs leading-5"
                                            >
                                                <span className="font-semibold text-amber-600 dark:text-amber-400">
                                                    [{item.rule}]
                                                </span>{" "}
                                                {item.location && (
                                                    <span className="text-muted-foreground">{item.location}：</span>
                                                )}
                                                <span className="whitespace-pre-wrap break-words text-foreground">
                                                    {item.detail}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <details className="rounded border border-border bg-muted/40 p-2.5 text-xs">
                                <summary className="cursor-pointer font-medium text-muted-foreground">
                                    查看原始 JSON 报告
                                </summary>
                                <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-foreground">
                                    {JSON.stringify(project.lastValidation.report, null, 2)}
                                </pre>
                            </details>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
