import type {
    DramaProjectState,
    DramaSourceMode,
    GateId,
    GateRecord,
    GateTransitionInput,
} from "./types.js";

export const GATE_ORDER: readonly GateId[] = [
    "G1",
    "G1A",
    "G2",
    "G3",
    "G4",
    "G5",
    "G6",
    "G7",
    "G7B",
    "G8",
] as const;

export const GATE_META: Record<GateId, { label: string; phase: string }> = {
    G1: { label: "立项与分流", phase: "L1·P0" },
    G1A: { label: "改编拆书映射", phase: "L1·P0A" },
    G2: { label: "方向卡与双版大纲", phase: "L1·P1" },
    G3: { label: "分集故事卡", phase: "L2·U1" },
    G4: { label: "分批正文与自动校验", phase: "L3·B1" },
    G5: { label: "多视角会诊与问题单", phase: "L3·B2" },
    G6: { label: "D1台词精修与盲读", phase: "L4·D1" },
    G7: { label: "D2合规终审与五件套", phase: "L4·D2" },
    G7B: { label: "剧本文字分镜", phase: "L4·D3-2" },
    G8: { label: "D3双轨AI制作验收", phase: "L4·D3" },
};

export const MAX_SINGLE_GATE_RECYCLES = 3;
export const MAX_TOTAL_RECYCLES = 5;

export class DramaGateError extends Error {
    constructor(
        public readonly code: string,
        message: string,
        public readonly status = 400,
    ) {
        super(message);
        this.name = "DramaGateError";
    }
}

export const GATES_REQUIRING_VALIDATION: ReadonlySet<GateId> = new Set(["G4", "G6", "G7", "G8"]);

export function getGateMissingRequirements(project: DramaProjectState, gateId: GateId): string[] {
    const rec = project.gates[gateId];
    if (!rec || rec.status === "SKIPPED") return [];
    const missing: string[] = [];
    if (!rec.executed) {
        missing.push(`尚未执行 ${gateId}（${rec.label}）步骤生成`);
    }
    if (GATES_REQUIRING_VALIDATION.has(gateId) && rec.validationPassed !== true) {
        missing.push(`${gateId} 对应的确定性 Python 校验尚未通过（需 exit=0）`);
    }
    return missing;
}

export function createInitialGates(sourceMode: DramaSourceMode, now: string): Record<GateId, GateRecord> {
    const isAdaptation = sourceMode !== "original";
    const records = {} as Record<GateId, GateRecord>;
    for (const id of GATE_ORDER) {
        const meta = GATE_META[id];
        let status: GateRecord["status"] = "LOCKED";
        if (id === "G1") {
            status = "IN_PROGRESS";
        } else if (id === "G1A" && !isAdaptation) {
            status = "SKIPPED";
        }
        records[id] = {
            id,
            label: meta.label,
            phase: meta.phase,
            status,
            recycleCount: 0,
            executed: false,
            updatedAt: now,
        };
    }
    return records;
}

export function getPreviousRequiredGate(gate: GateId, sourceMode: DramaSourceMode): GateId | null {
    const idx = GATE_ORDER.indexOf(gate);
    if (idx <= 0) return null;
    for (let i = idx - 1; i >= 0; i -= 1) {
        const prev = GATE_ORDER[i];
        if (prev === "G1A" && sourceMode === "original") continue;
        return prev;
    }
    return null;
}

export function getNextGate(gate: GateId, sourceMode: DramaSourceMode): GateId | null {
    const idx = GATE_ORDER.indexOf(gate);
    if (idx < 0 || idx >= GATE_ORDER.length - 1) return null;
    for (let i = idx + 1; i < GATE_ORDER.length; i += 1) {
        const next = GATE_ORDER[i];
        if (next === "G1A" && sourceMode === "original") continue;
        return next;
    }
    return null;
}

export function isUpstreamReadOnlyPath(relativePath: string): boolean {
    const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    return /^0[1-7](?:[A-Z])?(?:-|\/|$)/.test(normalized);
}

export function resetForRevalidation(project: DramaProjectState, target: GateId, now: string) {
    if (GATE_ORDER.indexOf(target) <= GATE_ORDER.indexOf("G2")) project.direction = undefined;
    project.lastValidation = undefined;
    project.d3SpendAuthorized = false;
    if (target !== "G8") {
        project.upstreamReadOnly = false;
        project.d3Enabled = false;
    }
    for (const id of GATE_ORDER.slice(GATE_ORDER.indexOf(target))) {
        const gate = project.gates[id];
        if (gate.status === "SKIPPED") continue;
        gate.status = id === target ? "RECYCLE" : "LOCKED";
        gate.executed = false;
        gate.validationPassed = undefined;
        gate.updatedAt = now;
    }
    project.activeGate = target;
}

export function applyGateTransition(
    project: DramaProjectState,
    gateId: GateId,
    input: GateTransitionInput,
    now = new Date().toISOString(),
): DramaProjectState {
    if (!GATE_ORDER.includes(gateId)) {
        throw new DramaGateError("INVALID_GATE", `未知门禁节点: ${gateId}`, 400);
    }

    if ([input.note, input.category, input.approver, input.targetGate].some((value) => value !== undefined && typeof value !== "string")) {
        throw new DramaGateError("INVALID_TRANSITION", "门禁说明、分类、审批人和目标必须为文本", 400);
    }
    const next: DramaProjectState = structuredClone(project);
    const current = next.gates[gateId];

    if (current.status === "SKIPPED") {
        throw new DramaGateError("GATE_SKIPPED", `原创项目无需执行 ${gateId}`, 409);
    }

    // Check global freeze unless unfreezing the escalated gate
    const escalatedGate = GATE_ORDER.find((id) => next.gates[id].status === "ESCALATED");
    if (escalatedGate && input.action !== "unfreeze") {
        throw new DramaGateError(
            "PROJECT_ESCALATED",
            `项目已在 ${escalatedGate} 触发双轨升级冻结（ESCALATED），请先由人工审批解冻后再继续流转。`,
            409,
        );
    }

    if (input.action === "unfreeze") {
        if (current.status !== "ESCALATED") {
            throw new DramaGateError("NOT_ESCALATED", `门禁 ${gateId} 当前未处于冻结状态`, 409);
        }
        if (!input.approver?.trim() || !input.note?.trim()) {
            throw new DramaGateError("APPROVAL_REQUIRED", "解除 ESCALATED 冻结必须填写审批人与解冻说明", 400);
        }
        const ticket = next.recycleTickets[0];
        if (!ticket || ticket.fromGate !== gateId || ticket.status === "REVALIDATED") {
            throw new DramaGateError("MISSING_TICKET", "缺少对应的冻结问题单", 409);
        }
        ticket.approval = { approver: input.approver.trim(), note: input.note.trim(), approvedAt: now };
        ticket.status = "OPEN";
        resetForRevalidation(next, ticket.targetGate, now);
        next.gates[ticket.targetGate].status = "IN_PROGRESS";
        next.gates[ticket.targetGate].note = `[人工解冻:${input.approver.trim()}] ${input.note.trim()}`;
        next.updatedAt = now;
        return next;
    }

    // Enforce predecessor hard lock (no gate skipping)
    const prevGate = getPreviousRequiredGate(gateId, next.sourceMode);
    if (prevGate && next.gates[prevGate].status !== "GO") {
        throw new DramaGateError(
            "PREDECESSOR_LOCKED",
            `前置门禁 ${prevGate} 尚未放行（当前状态: ${next.gates[prevGate].status}），禁止跳门操作 ${gateId}`,
            409,
        );
    }

    if (input.action === "start") {
        if (current.status === "GO") {
            throw new DramaGateError("GATE_ALREADY_PASSED", "已放行的门禁请通过返工重新开启", 409);
        }
        if (gateId === "G8") {
            next.d3Enabled = true;
            next.upstreamReadOnly = true;
        }
        current.status = "IN_PROGRESS";
        if (input.note?.trim()) current.note = input.note.trim();
        current.updatedAt = now;
        next.activeGate = gateId;
        next.updatedAt = now;
        return next;
    }

    if (input.action === "go") {
        if (current.status !== "IN_PROGRESS" && current.status !== "RECYCLE") {
            throw new DramaGateError(
                "GATE_NOT_ACTIVE",
                `门禁 ${gateId} 当前状态为 ${current.status}，必须先进入施工中才能放行`,
                409,
            );
        }
        const missing = getGateMissingRequirements(next, gateId);
        if (missing.length > 0) {
            throw new DramaGateError(
                "GATE_REQUIREMENTS_UNMET",
                `无法放行 ${gateId}：${missing.join("；")}`,
                409,
            );
        }
        current.status = "GO";
        for (const ticket of next.recycleTickets) {
            if (ticket.fromGate === gateId && ticket.status === "OPEN") {
                ticket.status = "REVALIDATED";
                ticket.revalidatedAt = now;
            }
        }
        if (input.note?.trim()) current.note = input.note.trim();
        current.updatedAt = now;

        const following = getNextGate(gateId, next.sourceMode);
        if (following && next.gates[following].status === "LOCKED") {
            if (following === "G8") {
                // G8 requires explicit human start after G7B Go, keep LOCKED until started
                next.activeGate = gateId;
            } else {
                next.gates[following].status = "IN_PROGRESS";
                next.gates[following].updatedAt = now;
                next.activeGate = following;
            }
        } else {
            next.activeGate = gateId;
        }
        next.updatedAt = now;
        return next;
    }

    if (input.action === "recycle") {
        if (current.status === "LOCKED") {
            throw new DramaGateError("GATE_LOCKED", "尚未启动的门禁不能发起返工", 409);
        }
        const target = input.targetGate ?? gateId;
        if (!GATE_ORDER.includes(target)) {
            throw new DramaGateError("INVALID_TARGET_GATE", `无效的退回目标门禁: ${target}`, 400);
        }
        if (GATE_ORDER.indexOf(target) > GATE_ORDER.indexOf(gateId)) {
            throw new DramaGateError("INVALID_RECYCLE_DIRECTION", `退回目标 ${target} 不能晚于当前门禁 ${gateId}`, 400);
        }
        if (target === "G1A" && next.sourceMode === "original") {
            throw new DramaGateError("INVALID_TARGET_GATE", "原创项目不存在 G1A，不能退回至 G1A", 400);
        }
        const reason = input.note?.trim();
        if (!reason) {
            throw new DramaGateError("RECYCLE_REASON_REQUIRED", "执行 Recycle 退回必须填写明确原因", 400);
        }

        current.recycleCount += 1;
        next.totalRecycleCount += 1;
        next.recycleTickets.unshift({
            status: "OPEN",
            id: `RCY-${String(next.recycleTickets.length + 1).padStart(3, "0")}`,
            fromGate: gateId,
            targetGate: target,
            category: input.category?.trim() || "内容返工",
            reason,
            createdAt: now,
        });

        const shouldEscalate =
            current.recycleCount >= MAX_SINGLE_GATE_RECYCLES ||
            next.totalRecycleCount >= MAX_TOTAL_RECYCLES;

        resetForRevalidation(next, target, now);
        next.gates[target].note = `[来自 ${gateId} 退回] ${reason}`;
        if (shouldEscalate) {
            current.status = "ESCALATED";
            current.note = `触发双轨升级冻结（单门 ${current.recycleCount}/${MAX_SINGLE_GATE_RECYCLES}，全局 ${next.totalRecycleCount}/${MAX_TOTAL_RECYCLES}）：${reason}`;
            next.activeGate = gateId;
        }
        next.updatedAt = now;
        return next;
    }

    throw new DramaGateError("INVALID_ACTION", `不支持的门禁动作: ${String(input.action)}`, 400);
}
