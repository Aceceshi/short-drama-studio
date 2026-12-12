import { DramaGateError } from "./gates.js";
import type { DramaWorkspaceStore } from "./workspace.js";

/** Reload consent immediately before dispatch, including queued work. */
export async function requireD3Spend(store: DramaWorkspaceStore, id: string) {
    const state = await store.getProject(id);
    if (state.gates.G7.status !== "GO" || state.gates.G7B.status !== "GO" || !state.d3Enabled || state.d3SpendAuthorized !== true ||
        ["LOCKED", "ESCALATED"].includes(state.gates.G8.status)) {
        throw new DramaGateError("D3_SPEND_LOCKED", "请先启动 D3 并开启消费授权", 409);
    }
}
