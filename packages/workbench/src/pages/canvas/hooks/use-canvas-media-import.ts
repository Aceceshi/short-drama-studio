import { useCallback, type DragEvent } from "react";
import type { CanvasAssetInput } from "@infinite-canvas/plugin-sdk";
import { canvasImportMedia, canvasInsertAsset } from "@infinite-canvas/plugin-sdk/builtin";
import type { Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { isAudioFile } from "@workbench/lib/canvas/canvas-generation-helpers";
import { registerChangedCanvasAssets } from "@workbench/lib/canvas/register-canvas-asset";
import type { CanvasSession } from "@workbench/lib/canvas/canvas-session";

export function useCanvasMediaImport(
    commandOptions: Parameters<typeof executeCommand>[2] & { session: CanvasSession },
    screenToCanvas: (x: number, y: number) => Position,
    getCanvasCenter?: () => Position,
) {
    const handleDrop = useCallback(
        (event: DragEvent<HTMLDivElement>) => {
            event.preventDefault();
            const files = Array.from(event.dataTransfer.files).filter(
                (item) => item.type.startsWith("image/") || item.type.startsWith("video/") || isAudioFile(item),
            );
            if (!files.length) return;

            const position = screenToCanvas(event.clientX, event.clientY);
            const before = commandOptions.session.getSnapshot().nodes;
            void executeCommand(canvasImportMedia, { files, position }, commandOptions).then((snapshot) => {
                if (!commandOptions.scope.signal.aborted) registerChangedCanvasAssets(before, snapshot.nodes);
            }).catch((error) => {
                if (!commandOptions.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
            });
        },
        [commandOptions, screenToCanvas],
    );

    const handleAssetInsert = useCallback(async (asset: CanvasAssetInput, signal: AbortSignal) => {
        await executeCommand(canvasInsertAsset, { asset, position: getCanvasCenter!() }, { ...commandOptions, signal });
    }, [commandOptions, getCanvasCenter]);

    return { handleDrop, handleAssetInsert };
}
