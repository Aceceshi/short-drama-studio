import { useEffect } from "react";
import { useMatch } from "react-router-dom";
import { Popover as PopoverPrimitive } from "radix-ui";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { Check, FolderUp, Sparkles } from "lucide-react";

import { canvasThemes } from "@workbench/lib/canvas-theme";
import { ensureAgentSkillsLoaded, useAgentSkillStore } from "@workbench/stores/use-agent-skill-store";
import { useAgentStore } from "@workbench/stores/use-agent-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import "./agent-skills.css";

const EMPTY_IDS: string[] = [];

export function AgentSkillPicker({ disabled }: { disabled?: boolean }) {
    const projectId = useMatch("/canvas/:id")!.params.id!;
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const panelOpen = useAgentStore((state) => state.panelOpen);
    const skills = useAgentSkillStore((state) => state.skills);
    const selectedIds = useAgentSkillStore((state) => state.selectedSkillIds[projectId] ?? EMPTY_IDS);
    const toggleSkillForChat = useAgentSkillStore((state) => state.toggleSkillForChat);

    useEffect(() => {
        if (panelOpen) void ensureAgentSkillsLoaded();
    }, [panelOpen]);

    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="agent-panel-action relative"
                    aria-label="调用技能"
                    title={selectedIds.length ? `已挂载 ${selectedIds.length} 个技能` : "选择技能来生成"}
                    disabled={disabled}
                >
                    <Sparkles className="size-4" />
                    {selectedIds.length ? (
                        <span
                            className="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full text-[10px] font-medium leading-none"
                            style={{ background: theme.node.text, color: theme.node.panel }}
                        >
                            {selectedIds.length}
                        </span>
                    ) : null}
                </Button>
            </PopoverTrigger>
            {panelOpen ? (
                <PopoverContent
                    side="top"
                    align="start"
                    sideOffset={4}
                    aria-label="选择要调用的技能"
                    data-canvas-shortcuts-ignore
                    className="agent-skill-picker-card generation-workspace-controls workbench-dialog"
                    style={{ color: theme.node.text }}
                >
                    <div className="mb-2 flex items-center justify-between gap-2 px-1">
                        <span className="text-xs font-medium">调用技能</span>
                        <PopoverPrimitive.Close asChild>
                            <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => useAgentStore.getState().setAgentState({ activeTab: "skills" })}
                            >
                                <FolderUp className="size-3" />
                                <span>上传 / 管理</span>
                            </Button>
                        </PopoverPrimitive.Close>
                    </div>
                    {skills.length ? (
                        <div className="max-h-56 space-y-1 overflow-y-auto">
                            {skills.map((skill) => {
                                const selected = selectedIds.includes(skill.id);
                                return (
                                    <button
                                        key={skill.id}
                                        type="button"
                                        className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-black/5 dark:hover:bg-white/10"
                                        style={{ background: selected ? theme.toolbar.activeBg : undefined }}
                                        onClick={() => toggleSkillForChat(projectId, skill.id)}
                                    >
                                        <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border" style={{ borderColor: selected ? theme.node.text : theme.node.stroke }}>
                                            {selected ? <Check className="size-3" /> : null}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <div className="truncate text-xs font-medium">{skill.name}</div>
                                            <div className="line-clamp-1 text-[11px]" style={{ color: theme.node.muted }}>{skill.description}</div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="px-2 py-4 text-center text-xs" style={{ color: theme.node.muted }}>
                            还没有上传技能，点击右上角「上传 / 管理」导入技能文件夹或压缩包。
                        </div>
                    )}
                </PopoverContent>
            ) : null}
        </Popover>
    );
}
