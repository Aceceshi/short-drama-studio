import { buildTimeSlots } from "@infinite-canvas/shared/drama";
import { useEffect, useState } from "react";
import { ArrowUp, LoaderCircle, Maximize2, RefreshCw, Square } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@infinite-canvas/plugin-sdk/ui/tooltip";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { CanvasDialog } from "./canvas-dialog";

import { ModelPicker } from "@workbench/components/model-picker";
import { defaultConfig, resolveModelForCapability, useConfigStore, useEffectiveConfig, type AiConfig } from "@workbench/stores/use-config-store";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { computeMediaSize, inferMediaScale } from "@workbench/lib/media-size";
import { getNodeDefinition } from "@workbench/lib/canvas/node-registry";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasPromptLibrary } from "./canvas-prompt-library";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasPromptChipInput } from "./canvas-prompt-chip-input";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import { type CanvasGenerationMode, type CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import type { CanvasNodeContext, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { canvasApply, nodeGenerate, nodeStop } from "@infinite-canvas/plugin-sdk/builtin";
import { hostActions } from "@workbench/lib/canvas/host-actions";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { buildNodeMentionReferences } from "@workbench/lib/canvas/canvas-resource-references";
import { applyNodeConfigPatch } from "@workbench/lib/canvas/canvas-node-factory";
import { isNodeGenerationStopped } from "@workbench/lib/canvas/confirm-node-stop";
import { CanvasNodeReferenceBar } from "./canvas-node-reference-bar";
import { requestImageQuestion } from "@workbench/services/api/image";

export type CanvasNodeGenerationMode = CanvasGenerationMode;

type CanvasNodePromptPanelProps = {
    ctx: CanvasNodeContext;
    mode: CanvasNodeGenerationMode;
    onImageSettingsOpenChange?: (open: boolean) => void;
};

export function CanvasNodePromptPanel({ ctx, mode, onImageSettingsOpenChange }: CanvasNodePromptPanelProps) {
    const { node, isGenerating: isRunning } = ctx;
    const nodes = ctx.getNodes();
    const connectedNodes = ctx.getUpstream();
    const mentionReferences = buildNodeMentionReferences(node, nodes, ctx.getConnections(), ctx.scope);
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const fixedRatio = mode === "image" ? getNodeDefinition(node.type)?.useBuiltinPanel?.imageAspectRatio : undefined;
    const nodeConfig = buildNodeConfig(globalConfig, node, mode);
    // 固定宽高比的节点只保留分辨率选择，尺寸统一按该比例换算，一次生成一张。
    const config = fixedRatio ? { ...nodeConfig, size: computeMediaSize(inferMediaScale(nodeConfig.size) === "auto" ? "2k" : inferMediaScale(nodeConfig.size), fixedRatio), count: "1" } : nodeConfig;
    const hasTextContent = mode === "text" && Boolean(node.metadata?.content);
    const hasImageContent = mode === "image" && Boolean(node.metadata?.storageKey || node.metadata?.content);
    const canUseReferences = mentionReferences.some((reference) => reference.nodeId !== node.id && (mode === "audio" ? reference.kind === "text" : mode !== "text" || reference.kind === "text" || reference.kind === "image"));
    const [prompt, setPrompt] = useState(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
    const [expanded, setExpanded] = useState(false);
    const [rebuildingStoryboards, setRebuildingStoryboards] = useState(false);
    const isEpisodeScriptNode = mode === "text" && (node.metadata?.dramaRole === "episode-script" || node.id.startsWith("drama-d3-script-"));
    const singleShot = mode === "text" && node.metadata?.dramaRole === "storyboard-prompt";
    const scriptNode = isEpisodeScriptNode ? node : singleShot ? connectedNodes.find(item =>
        item.metadata?.dramaRole === "episode-script" && item.metadata.dramaEpisode === node.metadata?.dramaEpisode) : undefined;
    const episodePrompts = scriptNode ? ctx.getConnections()
        .filter(edge => edge.fromNodeId === scriptNode.id)
        .map(edge => nodes.find(item => item.id === edge.toNodeId))
        .filter((item): item is ReadonlyCanvasNode => Boolean(item?.type === "text" &&
            item.metadata?.dramaRole === "storyboard-prompt" && item.metadata.dramaEpisode === scriptNode.metadata?.dramaEpisode))
        .sort((a, b) => a.position.y - b.position.y) : [];
    const downstreamPromptNodes = singleShot ? episodePrompts.filter(item => item.id === node.id) : episodePrompts;
    const report = (error: unknown) => { if (!ctx.scope.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); };
    const onConfigChange = (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
        const current = ctx.getNode(nodeId);
        if (!current) return;
        const next = applyNodeConfigPatch(structuredClone(current) as CanvasNodeData, patch);
        const size = next.width !== current.width || next.height !== current.height ? { width: next.width, height: next.height, position: next.position } : undefined;
        void ctx.commands.execute(canvasApply, { ops: [{ type: "update_node", id: nodeId, metadata: patch, patch: size }] }, { scope: ctx.scope }).catch(report);
    };
    const onStartReferenceSelection = (nodeId: string) => { void hostActions.nodeSelectReferences({ nodeId }, ctx.scope.signal).catch(report); };
    const onDisconnectReference = (fromNodeId: string, toNodeId: string) => {
        const ids = ctx.getConnections().filter((edge) => edge.fromNodeId === fromNodeId && edge.toNodeId === toNodeId).map((edge) => edge.id);
        void ctx.commands.execute(canvasApply, { ops: [{ type: "delete_connections", ids }] }, { scope: ctx.scope }).catch(report);
    };

    // Restore prompts only when switching nodes; preserve the current input after generation on the same node.
    useEffect(() => {
        setPrompt(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id]);

    const updatePrompt = (value: string) => {
        setPrompt(value);
        onConfigChange(node.id, { composerContent: value });
    };

    const submit = () => {
        const text = prompt;
        if ((!text && !canUseReferences) || isRunning) return;
        void ctx.commands.execute(nodeGenerate, { nodeId: node.id, mode, prompt: text }, { scope: ctx.scope }).catch((error) => {
            if (!isNodeGenerationStopped(error)) report(error);
        });
    };

    const openExpandedEditor = () => {
        setExpanded(true);
    };

    const rebuildDownstreamStoryboards = async () => {
        if (!scriptNode || rebuildingStoryboards || downstreamPromptNodes.length === 0) return;
        const scriptText = String(scriptNode.metadata?.content || "").trim();
        if (!scriptText) {
            toast.error("当前剧本原文节点为空，请先填写剧本内容。", workbenchMessageOptions.error);
            return;
        }
        const track = node.metadata?.dramaTrack === "S" ? "S" : "J";
        const epNum = Number(node.metadata?.dramaEpisode) || 1;
        const packCount = downstreamPromptNodes.length;
        const duration = scriptNode.metadata?.dramaShotDuration === 30 ||
            /视频时长：30秒|连续镜头指令（30秒）/.test(String(downstreamPromptNodes[0].metadata?.content)) ? 30 : 15;
        const extraInstruction = prompt.trim();
        const aiPrompt = [
            singleShot
                ? `请为第 ${epNum} 集重推第 ${episodePrompts.findIndex(item => item.id === node.id) + 1} 镜，只输出 1 个连续的 ${duration} 秒视频生成包，保留本镜剧情范围。原镜头：${node.metadata?.content ?? ""}`
                : `你是 AI 影视分镜导演。请将以下《第 ${epNum} 集》剧本拆分为 ${packCount} 个连续的 ${duration} 秒视频生成包（完整覆盖本集剧情）。`,
            `每个包拆分为 5 个 ${duration / 5} 秒镜头（shots 数组长度必须为 5）。`,
            extraInstruction ? `额外修改要求：${extraInstruction}` : "",
            "请只输出合法 JSON 数组（不要输出解释文字），结构如下：",
            "[",
            JSON.stringify({ visualStyle: "本段 9:16 竖屏电影视觉风格与布光描述", shots: buildTimeSlots(duration).map(slot => `${slot}画面描述`) }),
            "]",
            "要求：每条镜头描述 40–150 字，画面具象可拍，且必须使用 `@角色_主角.png` 和 `@场景_主场景.png` 引用资产，严禁出现 `### 景别`、`镜头目的：`、`Gate`、`TODO` 等字样。",
            `\n【剧本原文】：\n${scriptText.slice(0, 4500)}`,
        ].filter(Boolean).join("\n");

        setRebuildingStoryboards(true);
        try {
            const raw = await requestImageQuestion(config, [{ role: "user", content: aiPrompt }], () => {}, {
                signal: ctx.scope.signal,
                taskId: crypto.randomUUID(),
                target: { page: "canvas", projectId: ctx.getSnapshot().projectId, nodeId: node.id },
            });
            const parsed = parseStoryboardJson(raw);
            if (!Array.isArray(parsed) || parsed.length !== packCount) {
                throw new Error(`分镜模型未返回完整的 ${packCount} 个镜头包，请重试`);
            }
            const ops = downstreamPromptNodes.map((targetNode, index) => {
                const pack = parsed[index] as { visualStyle?: unknown; shots?: unknown[] };
                const shots = Array.isArray(pack?.shots) ? pack.shots.map(extractStoryboardShot).filter(Boolean) : [];
                if (shots.length !== 5) {
                    throw new Error(`第 ${index + 1} 个镜头包仅返回 ${shots.length} 条有效分镜（需 5 条），请重试`);
                }
                const content = formatStoryboardMarkdown(track, duration, String(pack?.visualStyle ?? ""), shots);
                return { type: "update_node" as const, id: targetNode.id, metadata: { status: "success" as const, content } };
            });
            await ctx.commands.execute(canvasApply, { ops }, { scope: ctx.scope });
            toast.success(`已根据剧本原文重推并更新 ${ops.length} 个视频分镜提示词。`, workbenchMessageOptions.success);
        } catch (error) {
            if (!ctx.scope.signal.aborted) {
                toast.error(error instanceof Error ? error.message : getPluginErrorMessage(error), workbenchMessageOptions.error);
            }
        } finally {
            setRebuildingStoryboards(false);
        }
    };

    const promptPlaceholder = ({ "image": "描述要生成的图片内容", "video": "描述要生成的视频内容", "audio": "描述要生成的音频内容", "text": "请输入你想要生成的文本内容", "editImage": "请输入你想要把这张图修改成什么", "editText": "请输入你想要将本段文本修改成什么" } as Record<string, string>)[mode === "image" && hasImageContent ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode];

    return (
        <div
            data-canvas-no-zoom
            className="rounded-2xl border p-3 shadow-2xl backdrop-blur"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <CanvasNodeReferenceBar nodeId={node.id} scope={ctx.scope} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} />
            <CanvasPromptChipInput
                value={prompt}
                references={mentionReferences}
                onChange={updatePrompt}
                onSubmit={submit}
                className="thin-scrollbar h-40 w-full cursor-text resize-none rounded-xl px-3 py-2 text-sm leading-5 outline-none"
                style={{ background: "transparent", color: theme.node.text }}
                placeholder={promptPlaceholder}
            />

            <div className="mt-2 flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <Tooltip><TooltipTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 rounded-full" style={{ color: theme.node.text }} onClick={openExpandedEditor} aria-label="放大编辑"><Maximize2 className="size-3.5" /></Button>
                    </TooltipTrigger><TooltipContent>放大编辑</TooltipContent></Tooltip>
                    <CanvasPromptLibrary onSelect={updatePrompt} />
                    {mode === "image" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="image" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasImageSettingsPopover
                                config={config}
                                fixedRatio={fixedRatio}
                                placement="topLeft"
                                buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3"
                                onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })}
                                onMissingConfig={() => openConfigDialog(true)}
                                onOpenChange={onImageSettingsOpenChange}
                            />
                        </>
                    ) : mode === "video" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="video" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasVideoSettingsPopover config={config} buttonClassName="!h-10 !max-w-[220px] !justify-start !rounded-full !px-3" onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))} />
                        </>
                    ) : mode === "audio" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="audio" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasAudioSettingsPopover config={config} buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3" onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
                        </>
                    ) : (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="text" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} onConfigChange={(_, value) => onConfigChange(node.id, { reasoningEffort: value })} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
                        </>
                    )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    {downstreamPromptNodes.length > 0 ? (
                        <Button
                            type="button"
                            variant="secondary"
                            className="h-10 shrink-0 rounded-full px-3"
                            disabled={rebuildingStoryboards || isRunning}
                            onClick={() => void rebuildDownstreamStoryboards()}
                        >
                            {rebuildingStoryboards ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                            <span className="text-xs font-medium">{rebuildingStoryboards ? "重推中..." : singleShot ? "重推本镜" : `重推分镜 (${downstreamPromptNodes.length})`}</span>
                        </Button>
                    ) : null}
                    <Button
                        type="button" variant={isRunning ? "destructive" : "default"}
                        className="h-10 min-w-16 shrink-0 rounded-full px-3"
                        disabled={!isRunning && !prompt && !canUseReferences}
                        onClick={() => (isRunning ? void ctx.commands.execute(nodeStop, { nodeId: node.id, confirm: true }, { scope: ctx.scope }).catch(report) : submit())}
                        aria-label={(isRunning ? "停止生成" : "生成")}
                    >
                        <span className="flex items-center gap-1.5">
                            {isRunning ? (
                                <>
                                    <LoaderCircle className="size-4 animate-spin" />
                                    <Square className="size-3.5 fill-current" />
                                    <span className="text-xs font-medium">停止</span>
                                </>
                            ) : (
                                <ArrowUp className="size-4" />
                            )}
                        </span>
                    </Button>
                </div>
            </div>
            <CanvasDialog title="编辑提示词" open={expanded} width={760} onClose={() => setExpanded(false)}>
                <div data-canvas-no-zoom className="pt-2" onWheelCapture={(event) => event.stopPropagation()}>
                    <CanvasNodeReferenceBar nodeId={node.id} scope={ctx.scope} nodes={nodes} connectedNodes={connectedNodes} onDisconnect={onDisconnectReference} onStartSelection={(nodeId) => { setExpanded(false); onStartReferenceSelection?.(nodeId); }} />
                    <CanvasPromptChipInput
                        value={prompt}
                        references={mentionReferences}
                        onChange={updatePrompt}
                        className="thin-scrollbar h-[52dvh] min-h-80 w-full cursor-text overflow-y-auto rounded-xl border p-4 text-[15px] leading-6 outline-none"
                        style={{ background: "transparent", borderColor: theme.toolbar.border, color: theme.node.text }}
                        placeholder={promptPlaceholder}
                    />
                </div>
            </CanvasDialog>
        </div>
    );
}

function buildNodeConfig(globalConfig: AiConfig, node: ReadonlyCanvasNode, mode: CanvasNodeGenerationMode): AiConfig {
    return {
        ...globalConfig,
        model: resolveModelForCapability(globalConfig, node.metadata?.model, mode),
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || (mode === "video" ? globalConfig.videoSize : globalConfig.size) || defaultConfig.size,
        videoSize: node.metadata?.size || globalConfig.videoSize || defaultConfig.videoSize,
        background: node.metadata?.background ?? globalConfig.background ?? defaultConfig.background,
        videoSeconds: node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
    };
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSize") return { size: value };
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    return { audioInstructions: value };
}

function parseStoryboardJson(raw: string): unknown {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fenced ? fenced[1] : raw).trim();
    const start = candidate.indexOf("[");
    const end = candidate.lastIndexOf("]");
    if (start === -1 || end === -1 || end <= start) return null;
    try {
        return JSON.parse(candidate.slice(start, end + 1));
    } catch {
        return null;
    }
}

function extractStoryboardShot(item: unknown): string {
    if (typeof item === "string") return item.trim();
    if (item && typeof item === "object") {
        const record = item as Record<string, unknown>;
        for (const key of ["prompt", "description", "content", "text", "shot"]) {
            if (typeof record[key] === "string" && record[key].trim()) return record[key].trim();
        }
    }
    return "";
}

function formatStoryboardMarkdown(track: "S" | "J", duration: 15 | 30, visualStyle: string, shots: string[]): string {
    const timeSlots = buildTimeSlots(duration);
    const cleanStyle = visualStyle.replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符/gi, "").trim()
        || (track === "S" ? "9:16 竖屏电影写实，Seedance 2.0 导演轨运镜，冷暖主辅光层次清晰。" : "9:16 竖屏影视写实风格，冷暖对比布光，浅景深电影质感。");
    const lines = track === "S"
        ? ["# Seedance 2.0 导演轨提示词", "", "## 资产锚点", "- @角色_主角.png：主角形象锚点", "- @场景_主场景.png：主场景空间锚点", "", "## 画面基调与运镜", cleanStyle, "", `## 连续镜头指令（${duration}秒）`, ""]
        : ["# 01｜资产引用", "- @角色_主角.png：主角形象参考", "- @场景_主场景.png：主场景空间参考", "", "# 02｜视觉风格", cleanStyle, "", "# 03｜禁止项", "禁止出现文字水印、画面畸变、多手指与光影闪烁。", "", "# 04｜分镜", `视频时长：${duration}秒`, ""];
    for (let i = 0; i < timeSlots.length; i += 1) {
        let shot = shots[i].replace(/Gate|Recycle|Context\s*Pack|TODO|TBD|待补充|占位符|镜头目的[：:]|视频生成执行词[：:]|###\s*(?:景别|机位|构图|画面内容|表演|台词与声音|接戏|布光|镜头目的)/gi, "").trim();
        if (track === "S") {
            if (!shot.includes("@角色_主角.png")) shot = `@角色_主角.png ${shot}`;
            if (!shot.includes("@场景_主场景.png")) shot = `${shot} 场景参考 @场景_主场景.png。`;
            lines.push(`${timeSlots[i]}：${shot}`);
        } else {
            if (!shot.includes("@角色_主角.png") && !shot.includes("@场景_主场景.png")) shot = `@场景_主场景.png 中，@角色_主角.png ${shot}`;
            if (shot.length > 420) shot = `${shot.slice(0, 415)}。`;
            lines.push(`## ${timeSlots[i]}`);
            lines.push(shot);
        }
    }
    return `${lines.join("\n")}\n`;
}
