import { useEffect, useState } from "react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { canvasApply } from "@infinite-canvas/plugin-sdk/builtin";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { ModelPicker } from "@workbench/components/model-picker";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { applyNodeConfigPatch } from "@workbench/lib/canvas/canvas-node-factory";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";
import type { CanvasViewController } from "@workbench/lib/canvas/canvas-view";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { hostContext } from "@workbench/lib/canvas/host-actions";
import { getNodeDefinition } from "@workbench/lib/canvas/node-registry";
import { normalizeGenerationOptions } from "@workbench/lib/generation-options";
import { computeMediaSize, computeVideoSize, inferMediaScale, parseVideoResolution } from "@workbench/lib/media-size";
import { useConfigStore, useEffectiveConfig } from "@workbench/stores/use-config-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { CanvasDialog } from "./canvas-dialog";

type ScopeMode = "selected" | "all";

type CanvasBatchSettingsDialogProps = {
    open: boolean;
    session: CanvasSession;
    view: CanvasViewController;
    onClose: () => void;
};

function getNodeMode(node: CanvasNodeData): "image" | "video" | null {
    const mode = getNodeDefinition(node.type)?.useBuiltinPanel?.mode;
    if (mode === "image" || mode === "video") return mode;
    if (node.type === CanvasNodeType.Image) return "image";
    if (node.type === CanvasNodeType.Video) return "video";
    return null;
}

export function CanvasBatchSettingsDialog({ open, session, view, onClose }: CanvasBatchSettingsDialogProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const canvas = open ? hostContext(session).canvas : undefined;
    const selectedIds = new Set(canvas?.getSelectedIds() ?? []);
    const allNodes = (canvas?.getNodes() ?? []) as CanvasNodeData[];
    const selectedNodes = allNodes.filter((node) => selectedIds.has(node.id));
    const hasSelectedTarget = selectedNodes.some((node) => getNodeMode(node) !== null);

    const [scopeMode, setScopeMode] = useState<ScopeMode>(hasSelectedTarget ? "selected" : "all");
    const [imageModel, setImageModel] = useState("");
    const [imageRatio, setImageRatio] = useState("");
    const [videoModel, setVideoModel] = useState("");
    const [videoRatio, setVideoRatio] = useState("");
    const [applying, setApplying] = useState(false);

    useEffect(() => {
        if (!open) return;
        setScopeMode(hasSelectedTarget ? "selected" : "all");
        setImageModel("");
        setImageRatio("");
        setVideoModel("");
        setVideoRatio("");
    }, [open, hasSelectedTarget]);

    const options = normalizeGenerationOptions(globalConfig.generationOptions);
    const imageRatios = options.imageRatio.filter((item) => item.enabled);
    const videoRatios = options.videoRatio.filter((item) => item.enabled);

    const targetNodes = scopeMode === "selected" ? selectedNodes : allNodes;
    const imageNodes = targetNodes.filter((node) => getNodeMode(node) === "image");
    const videoNodes = targetNodes.filter((node) => getNodeMode(node) === "video");
    const hasChanges = Boolean(imageModel || imageRatio || videoModel || videoRatio);

    const handleApply = async () => {
        if (!hasChanges || applying) return;
        const ops: { type: "update_node"; id: string; metadata: Partial<CanvasNodeMetadata>; patch?: { width: number; height: number; position: CanvasNodeData["position"] } }[] = [];

        for (const node of imageNodes) {
            const patch: Partial<CanvasNodeMetadata> = {};
            if (imageModel) patch.model = imageModel;
            const fixedRatio = getNodeDefinition(node.type)?.useBuiltinPanel?.imageAspectRatio;
            if (imageRatio && !fixedRatio) {
                const scale = inferMediaScale(node.metadata?.size || globalConfig.size || "auto");
                patch.size = computeMediaSize(scale, imageRatio);
            }
            if (Object.keys(patch).length === 0) continue;
            const next = applyNodeConfigPatch(structuredClone(node), patch);
            const size = next.width !== node.width || next.height !== node.height ? { width: next.width, height: next.height, position: next.position } : undefined;
            ops.push({ type: "update_node", id: node.id, metadata: patch, patch: size });
        }

        for (const node of videoNodes) {
            const patch: Partial<CanvasNodeMetadata> = {};
            if (videoModel) patch.model = videoModel;
            if (videoRatio) {
                const resolution = parseVideoResolution(node.metadata?.vquality || globalConfig.vquality);
                patch.size = computeVideoSize(resolution, videoRatio);
            }
            if (Object.keys(patch).length === 0) continue;
            const next = applyNodeConfigPatch(structuredClone(node), patch);
            const size = next.width !== node.width || next.height !== node.height ? { width: next.width, height: next.height, position: next.position } : undefined;
            ops.push({ type: "update_node", id: node.id, metadata: patch, patch: size });
        }

        if (ops.length === 0) {
            toast.info("没有需要更新的节点。", workbenchMessageOptions.info);
            return;
        }

        setApplying(true);
        try {
            await executeCommand(canvasApply, { ops }, { session, scope: view.scope, source: { kind: "ui" } });
            toast.success(`已批量更新 ${ops.length} 个节点设置。`, workbenchMessageOptions.success);
            onClose();
        } catch (error) {
            if (!view.scope.signal.aborted) {
                toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
            }
        } finally {
            setApplying(false);
        }
    };

    return (
        <CanvasDialog title="批量设置比例与模型" open={open} width={520} onClose={onClose}>
            <div data-canvas-no-zoom className="space-y-4 pt-1" style={{ color: theme.node.text }} onWheelCapture={(event) => event.stopPropagation()}>
                <div className="flex items-center justify-between gap-3">
                    <div className="inline-flex rounded-lg p-1" style={{ background: theme.toolbar.itemHover }}>
                        <ScopeButton active={scopeMode === "all"} theme={theme} onClick={() => setScopeMode("all")}>
                            全部节点
                        </ScopeButton>
                        <ScopeButton active={scopeMode === "selected"} disabled={!hasSelectedTarget} theme={theme} onClick={() => setScopeMode("selected")}>
                            仅选中节点
                        </ScopeButton>
                    </div>
                    <span className="text-xs" style={{ color: theme.node.muted }}>
                        图片 {imageNodes.length} 个 · 视频 {videoNodes.length} 个
                    </span>
                </div>

                <section className="space-y-2.5 rounded-xl border p-3" style={{ borderColor: theme.toolbar.border }}>
                    <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">图片节点（{imageNodes.length}）</span>
                        {(imageModel || imageRatio) ? (
                            <button type="button" className="text-xs opacity-65 hover:opacity-100" onClick={() => { setImageModel(""); setImageRatio(""); }}>
                                重置
                            </button>
                        ) : null}
                    </div>
                    <div className="space-y-1.5">
                        <div className="text-xs" style={{ color: theme.node.muted }}>模型（留空表示不修改）</div>
                        <ModelPicker
                            config={globalConfig}
                            value={imageModel}
                            onChange={setImageModel}
                            capability="image"
                            fullWidth
                            placeholder="不修改图片模型"
                            onMissingConfig={() => openConfigDialog(true)}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <div className="text-xs" style={{ color: theme.node.muted }}>比例</div>
                        <div className="flex flex-wrap gap-1.5">
                            <RatioPill selected={!imageRatio} theme={theme} onClick={() => setImageRatio("")}>不修改</RatioPill>
                            {imageRatios.map((item) => (
                                <RatioPill key={item.value} selected={imageRatio === item.value} theme={theme} onClick={() => setImageRatio(item.value)}>
                                    {item.value === "auto" ? "自动" : item.value}
                                </RatioPill>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="space-y-2.5 rounded-xl border p-3" style={{ borderColor: theme.toolbar.border }}>
                    <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">视频节点（{videoNodes.length}）</span>
                        {(videoModel || videoRatio) ? (
                            <button type="button" className="text-xs opacity-65 hover:opacity-100" onClick={() => { setVideoModel(""); setVideoRatio(""); }}>
                                重置
                            </button>
                        ) : null}
                    </div>
                    <div className="space-y-1.5">
                        <div className="text-xs" style={{ color: theme.node.muted }}>模型（留空表示不修改）</div>
                        <ModelPicker
                            config={globalConfig}
                            value={videoModel}
                            onChange={setVideoModel}
                            capability="video"
                            fullWidth
                            placeholder="不修改视频模型"
                            onMissingConfig={() => openConfigDialog(true)}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <div className="text-xs" style={{ color: theme.node.muted }}>比例</div>
                        <div className="flex flex-wrap gap-1.5">
                            <RatioPill selected={!videoRatio} theme={theme} onClick={() => setVideoRatio("")}>不修改</RatioPill>
                            {videoRatios.map((item) => (
                                <RatioPill key={item.value} selected={videoRatio === item.value} theme={theme} onClick={() => setVideoRatio(item.value)}>
                                    {item.value === "auto" ? "自动" : item.value}
                                </RatioPill>
                            ))}
                        </div>
                    </div>
                </section>

                <div className="flex items-center justify-end gap-2 pt-1">
                    <Button type="button" variant="ghost" onClick={onClose}>取消</Button>
                    <Button type="button" disabled={!hasChanges || applying || (imageNodes.length === 0 && videoNodes.length === 0)} onClick={() => void handleApply()}>
                        {applying ? "应用中..." : "应用设置"}
                    </Button>
                </div>
            </div>
        </CanvasDialog>
    );
}

function ScopeButton({ active, disabled, theme, onClick, children }: { active: boolean; disabled?: boolean; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onClick: () => void; children: string }) {
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onClick}
            className="h-7 rounded-md px-3 text-xs transition disabled:cursor-not-allowed disabled:opacity-40"
            style={active ? { background: theme.toolbar.panel, color: theme.node.text } : { color: theme.toolbar.item }}
        >
            {children}
        </button>
    );
}

function RatioPill({ selected, theme, onClick, children }: { selected: boolean; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onClick: () => void; children: string }) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="h-7 rounded-lg border px-2.5 text-xs transition hover:opacity-85"
            style={{
                borderColor: selected ? theme.node.text : theme.node.stroke,
                background: selected ? theme.toolbar.activeBg : "transparent",
                color: selected ? theme.node.text : theme.toolbar.item,
            }}
        >
            {children}
        </button>
    );
}
