import { useEffect, useRef, useState, type DragEvent } from "react";
import { useMatch } from "react-router-dom";
import { Popover as PopoverPrimitive } from "radix-ui";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { CheckSquare, ChevronDown, ChevronRight, CircleAlert, FileArchive, FileText, FolderUp, Play, Sparkles, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import dayjs from "dayjs";

import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { parseDroppedSkillData, parseSkillArchiveFile, parseSkillFolderFiles, type ParseSkillResult } from "@workbench/lib/agent/skill-parser";
import { ensureAgentSkillsLoaded, useAgentSkillStore } from "@workbench/stores/use-agent-skill-store";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import "./agent-skills.css";
import "./agent-history.css";

const EMPTY_IDS: string[] = [];

export function AgentSkillsView({ projectId: propProjectId, onUseSkill }: { projectId?: string; onUseSkill?: () => void } = {}) {
    const matchProjectId = useMatch("/canvas/:id")?.params.id;
    const projectId = propProjectId ?? matchProjectId ?? "create";
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const skills = useAgentSkillStore((state) => state.skills);
    const ready = useAgentSkillStore((state) => state.ready);
    const storageError = useAgentSkillStore((state) => state.storageError);
    const selectedIds = useAgentSkillStore((state) => state.selectedSkillIds[projectId] ?? EMPTY_IDS);
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const busy = useAgentStore((state) => Boolean(state.runningThreadId));

    const folderInputRef = useRef<HTMLInputElement>(null);
    const archiveInputRef = useRef<HTMLInputElement>(null);
    const [importing, setImporting] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

    useEffect(() => {
        void ensureAgentSkillsLoaded();
    }, []);

    useEffect(() => {
        const input = folderInputRef.current;
        if (!input) return;
        input.setAttribute("webkitdirectory", "");
        input.setAttribute("directory", "");
    }, []);

    if (deleteConfirmId && ((!onUseSkill && !panelOpen) || !skills.some((skill) => skill.id === deleteConfirmId))) {
        setDeleteConfirmId(null);
    }

    const commitImport = async (loader: () => Promise<ParseSkillResult>) => {
        setError(null);
        setImporting(true);
        try {
            const parsed = await loader();
            const summary = await useAgentSkillStore.getState().importPackages(parsed.skills, parsed.skippedFiles);
            const parts: string[] = [];
            if (summary.added.length) parts.push(`新增 ${summary.added.length} 个技能`);
            if (summary.updated.length) parts.push(`更新 ${summary.updated.length} 个技能`);
            if (summary.skippedFiles) parts.push(`已跳过 ${summary.skippedFiles} 个非文本或超大文件`);
            toast.success(parts.join("，") || "技能导入完成。", workbenchMessageOptions.success);
        } catch (err) {
            const message = err instanceof Error ? err.message : "技能导入失败，请检查文件格式。";
            setError(message);
            toast.error(message, workbenchMessageOptions.error);
        } finally {
            setImporting(false);
        }
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        if (importing) return;
        void commitImport(() => parseDroppedSkillData(event.dataTransfer));
    };

    const toggleSkillSelection = (skillId: string, enabled: boolean) => {
        const store = useAgentSkillStore.getState();
        const isCurrentlySelected = (store.selectedSkillIds[projectId] ?? []).includes(skillId);
        if (!isCurrentlySelected && !enabled) {
            void store.setSkillEnabled(skillId, true).catch(() => {
                toast.error("技能状态保存失败。", workbenchMessageOptions.error);
            });
        }
        store.toggleSkillForChat(projectId, skillId);
    };

    const useSkillInChat = (skillId: string, enabled: boolean) => {
        const store = useAgentSkillStore.getState();
        if (!enabled) {
            void store.setSkillEnabled(skillId, true).catch(() => {
                toast.error("技能状态保存失败。", workbenchMessageOptions.error);
            });
        }
        store.selectSkillForChat(projectId, skillId);
        if (onUseSkill) {
            onUseSkill();
        } else {
            useAgentStore.getState().setAgentState({ activeTab: "chat" });
        }
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="shrink-0 p-3 pb-2">
                <div
                    className="agent-skills-dropzone rounded-xl p-3.5 text-center"
                    data-dragging={dragging}
                    style={{ borderColor: dragging ? theme.node.text : theme.node.stroke }}
                    onDragOver={(event) => {
                        if (event.dataTransfer.types.includes("Files")) {
                            event.preventDefault();
                            event.stopPropagation();
                            setDragging(true);
                        }
                    }}
                    onDragLeave={(event) => {
                        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                            setDragging(false);
                        }
                    }}
                    onDrop={handleDrop}
                >
                    <input
                        ref={folderInputRef}
                        type="file"
                        multiple
                        hidden
                        onChange={(event) => {
                            const files = Array.from(event.target.files ?? []);
                            event.target.value = "";
                            if (files.length) void commitImport(() => parseSkillFolderFiles(files));
                        }}
                    />
                    <input
                        ref={archiveInputRef}
                        type="file"
                        accept=".zip,.skill,.tar,.tar.gz,.tgz"
                        hidden
                        onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            if (file) void commitImport(() => parseSkillArchiveFile(file));
                        }}
                    />
                    <div className="flex items-center justify-center gap-2">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={importing}
                            onClick={() => folderInputRef.current?.click()}
                        >
                            <FolderUp className="size-3.5" />
                            <span>上传文件夹</span>
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={importing}
                            onClick={() => archiveInputRef.current?.click()}
                        >
                            <FileArchive className="size-3.5" />
                            <span>上传压缩包</span>
                        </Button>
                    </div>
                    <p className="mt-2 text-xs leading-5" style={{ color: theme.node.muted }}>
                        {importing ? "正在解析技能包…" : "支持包含 SKILL.md 的技能文件夹，或 .zip / .skill / .tar.gz 压缩包，也可直接拖入此处"}
                    </p>
                    {error ? (
                        <p role="alert" className="mt-1.5 text-xs text-red-500">{error}</p>
                    ) : null}
                    {storageError ? (
                        <p role="alert" className="mt-1.5 text-xs text-red-500">技能存储暂时无法读取，请检查存储后重试。</p>
                    ) : null}
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
                {!ready ? (
                    <div className="py-10 text-center text-sm" style={{ color: theme.node.muted }}>正在加载技能…</div>
                ) : !skills.length ? (
                    <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
                        <Sparkles className="size-5 opacity-60" />
                        <p className="text-sm font-medium">还没有上传技能</p>
                        <p className="text-xs leading-5" style={{ color: theme.node.muted }}>
                            上传技能文件夹或压缩包后，可在聊天中挂载技能，让 Agent 按技能规范与参考文档自动生成画布内容。
                        </p>
                    </div>
                ) : (
                    <div className="flex flex-col gap-2">
                        {skills.map((skill) => {
                            const expanded = expandedId === skill.id;
                            const isSelected = selectedIds.includes(skill.id);
                            return (
                                <div
                                    key={skill.id}
                                    className="rounded-xl border p-3 transition"
                                    style={{
                                        borderColor: isSelected ? theme.node.text : theme.node.stroke,
                                        background: isSelected ? theme.toolbar.activeBg : undefined,
                                    }}
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <button
                                            type="button"
                                            className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
                                            onClick={() => setExpandedId(expanded ? null : skill.id)}
                                        >
                                            {expanded ? <ChevronDown className="mt-0.5 size-4 shrink-0 opacity-70" /> : <ChevronRight className="mt-0.5 size-4 shrink-0 opacity-70" />}
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="truncate text-sm font-medium">{skill.name}</span>
                                                    {isSelected ? (
                                                        <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-none" style={{ background: theme.node.stroke }}>
                                                            已挂载
                                                        </span>
                                                    ) : null}
                                                </div>
                                                <p className="mt-0.5 line-clamp-2 text-xs leading-5" style={{ color: theme.node.muted }}>
                                                    {skill.description}
                                                </p>
                                            </div>
                                        </button>
                                        <Switch
                                            size="sm"
                                            aria-label={`启用技能：${skill.name}`}
                                            checked={skill.enabled}
                                            onCheckedChange={(checked) => {
                                                void useAgentSkillStore.getState().setSkillEnabled(skill.id, checked).catch(() => {
                                                    toast.error("技能状态保存失败。", workbenchMessageOptions.error);
                                                });
                                            }}
                                        />
                                    </div>

                                    <div className="mt-2.5 flex items-center justify-between gap-2 pl-5">
                                        <span className="truncate text-[11px]" style={{ color: theme.node.muted }}>
                                            {skill.files.length} 个文件 · {dayjs(skill.updatedAt).format("MM-DD HH:mm")}
                                        </span>
                                        <div className="flex shrink-0 items-center gap-1">
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="xs"
                                                disabled={busy}
                                                onClick={() => toggleSkillSelection(skill.id, skill.enabled)}
                                            >
                                                {isSelected ? <CheckSquare className="size-3" /> : <Square className="size-3" />}
                                                <span>{isSelected ? "已勾选" : "勾选"}</span>
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="xs"
                                                disabled={busy}
                                                onClick={() => useSkillInChat(skill.id, skill.enabled)}
                                            >
                                                <Play className="size-3" />
                                                <span>去聊天</span>
                                            </Button>
                                            <Popover
                                                open={panelOpen && deleteConfirmId === skill.id}
                                                onOpenChange={(open) => setDeleteConfirmId(open ? skill.id : null)}
                                            >
                                                <PopoverTrigger asChild>
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon-sm"
                                                        className="agent-panel-action"
                                                        aria-label={`删除技能：${skill.name}`}
                                                    >
                                                        <Trash2 className="size-3.5" />
                                                    </Button>
                                                </PopoverTrigger>
                                                <PopoverContent
                                                    side="top"
                                                    sideOffset={5}
                                                    role="alertdialog"
                                                    aria-label="删除这个技能？"
                                                    data-canvas-shortcuts-ignore
                                                    className="agent-history-confirm generation-workspace-controls workbench-dialog"
                                                >
                                                    <div className="grid grid-cols-[14px_1fr] gap-x-2 gap-y-1">
                                                        <CircleAlert aria-hidden className="agent-history-warning mt-1 size-3.5" />
                                                        <strong className="font-semibold">删除这个技能？</strong>
                                                        <p className="col-start-2">删除后可随时重新上传。</p>
                                                    </div>
                                                    <div className="mt-2 flex justify-end gap-2">
                                                        <Button type="button" variant="outline" size="xs" onClick={() => setDeleteConfirmId(null)}>取 消</Button>
                                                        <Button
                                                            type="button"
                                                            size="xs"
                                                            onClick={async () => {
                                                                try {
                                                                    await useAgentSkillStore.getState().deleteSkill(skill.id);
                                                                    toast.success(`已删除技能「${skill.name}」`, workbenchMessageOptions.success);
                                                                } catch {
                                                                    toast.error("删除技能失败，请重试。", workbenchMessageOptions.error);
                                                                }
                                                                setDeleteConfirmId(null);
                                                            }}
                                                        >
                                                            删 除
                                                        </Button>
                                                    </div>
                                                    <PopoverPrimitive.Arrow width={14} height={7} className="fill-[var(--workbench-elevated-panel)]" />
                                                </PopoverContent>
                                            </Popover>
                                        </div>
                                    </div>

                                    {expanded ? (
                                        <div className="mt-3 space-y-2 border-t pt-2.5 pl-5" style={{ borderColor: theme.node.stroke }}>
                                            <div>
                                                <div className="mb-1 text-[11px] font-medium" style={{ color: theme.node.muted }}>
                                                    文件列表（入口：{skill.entryFile}）
                                                </div>
                                                <div className="flex flex-wrap gap-1">
                                                    {skill.files.map((file) => (
                                                        <span
                                                            key={file.path}
                                                            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]"
                                                            style={{ background: theme.toolbar.activeBg }}
                                                        >
                                                            <FileText className="size-3 opacity-70" />
                                                            <span>{file.path}</span>
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="mb-1 text-[11px] font-medium" style={{ color: theme.node.muted }}>指令预览</div>
                                                <pre className="agent-skill-preview">{skill.instructions.slice(0, 1500)}{skill.instructions.length > 1500 ? "\n…" : ""}</pre>
                                            </div>
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
