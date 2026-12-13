import type { CanvasDocument } from "@infinite-canvas/shared/canvas/schema/canvas";
import { ModelExecutionError, type ModelTaskTarget } from "@infinite-canvas/shared/model-http";
import type { FsStorage } from "../storage/fs-storage.js";
import { DramaGateError } from "./gates.js";
import { requireD3Spend } from "./spend.js";
import { DramaWorkspaceStore, resolveDramaWorkspaceRoot } from "./workspace.js";

/** Consent belongs to the linked project, including new nodes on renamed canvases. */
export async function checkCanvasSpend(storage: FsStorage, target?: ModelTaskTarget) {
    if (target?.page !== "canvas") return;
    const store = new DramaWorkspaceStore(resolveDramaWorkspaceRoot());
    const owners = (await store.listProjects()).filter((project) => project.d3CanvasId === target.projectId ||
        Object.values(project.d3Canvases ?? {}).includes(target.projectId));
    if (owners.length === 1) {
        try {
            await requireD3Spend(store, owners[0].id);
        } catch (error) {
            if (error instanceof DramaGateError) throw new ModelExecutionError("MODEL_FAILED", error.message);
            throw error;
        }
        return;
    }
    const canvas = (await storage.read<CanvasDocument>("projects", target.projectId))?.value;
    const isDramaNode = (id: string) => /^drama-(asset-|d3-)/.test(id);
    if (owners.length || isDramaNode(target.nodeId) || canvas?.nodes.some((node) => isDramaNode(node.id)) ||
        (canvas && /^【短剧】.* · D3-4$/.test(canvas.title))) {
        throw new ModelExecutionError("MODEL_FAILED", "短剧画布尚未正确关联，请从短剧工作台重新进入");
    }
}
