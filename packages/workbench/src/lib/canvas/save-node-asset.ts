import type { CommandContext } from "@infinite-canvas/plugin-sdk";
import type { CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { PluginError } from "@infinite-canvas/shared/plugins";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { getDataUrlByteSize } from "@workbench/lib/image-utils";
import { useAssetStore } from "@workbench/stores/use-asset-store";
import { readNodeResource } from "./node-registry";

export async function saveNodeAsset(node: CanvasNodeData, context: CommandContext) {
    const { addAsset } = useAssetStore.getState();
    const resource = readNodeResource(node, "execute", context.scope);
    if (resource?.kind === "text") {
        const content = resource.text;
        if (!content) throw new PluginError("PLUGIN_OPERATION_FAILED");
        addAsset({ kind: "text", title: node.metadata?.prompt?.slice(0, 24) || "画布文本", coverUrl: "", source: "Canvas", data: { content }, metadata: { source: "canvas", nodeId: node.id } });
    } else if (resource?.kind === "video") {
        if (!(resource.storageKey || resource.url)) throw new PluginError("PLUGIN_OPERATION_FAILED");
        addAsset({
            kind: "video",
            title: node.metadata?.prompt?.slice(0, 24) || "画布视频",
            coverUrl: "",
            source: "Canvas",
            data: { url: resource.url, storageKey: resource.storageKey, width: node.width, height: node.height, bytes: node.metadata?.bytes || 0, mimeType: node.metadata?.mimeType || "video/mp4" },
            metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
        });
    } else {
        if (resource?.kind !== "image" || !(resource.storageKey || resource.url)) throw new PluginError("PLUGIN_OPERATION_FAILED");
        addAsset({
            kind: "image",
            title: node.metadata?.prompt?.slice(0, 24) || "画布图片",
            coverUrl: "",
            source: "Canvas",
            data: {
                dataUrl: resource.url,
                storageKey: resource.storageKey,
                width: node.metadata?.naturalWidth || node.width,
                height: node.metadata?.naturalHeight || node.height,
                bytes: node.metadata?.bytes || (resource.url ? getDataUrlByteSize(resource.url) : 0),
                mimeType: node.metadata?.mimeType || "image/png",
            },
            metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
        });
    }
    toast.success("已加入我的资产", workbenchMessageOptions.success);
}
