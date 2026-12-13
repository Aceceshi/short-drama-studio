import type { DramaReference } from "@infinite-canvas/shared/drama";

export type DramaSourceMode = "original" | "novel" | "script" | "video";
export type DramaTier = "1min" | "2min";
export type GateId = "G1" | "G1A" | "G2" | "G3" | "G4" | "G5" | "G6" | "G7" | "G7B" | "G8";
export type GateStatus = "LOCKED" | "IN_PROGRESS" | "GO" | "RECYCLE" | "ESCALATED" | "SKIPPED";
export type ValidationKind = "g4" | "delivery" | "d3";

export const GATE_ORDER: readonly GateId[] = ["G1", "G1A", "G2", "G3", "G4", "G5", "G6", "G7", "G7B", "G8"] as const;
export const GATES_REQUIRING_VALIDATION: ReadonlySet<GateId> = new Set(["G4", "G6", "G7", "G8"]);

export function isGateCompleted(rec?: GateRecord): boolean {
    if (!rec || rec.status !== "GO" || rec.executed !== true) return false;
    if (GATES_REQUIRING_VALIDATION.has(rec.id)) {
        return rec.validationPassed === true;
    }
    return true;
}

function normalizeDramaProject(project: DramaProjectState): DramaProjectState {
    if (project?.gates && !project.gates.G7B) {
        const g8 = project.gates.G8;
        project.gates.G7B = {
            id: "G7B",
            label: "剧本文字分镜",
            phase: "L4·D3-2",
            status: g8 && g8.status !== "LOCKED" ? "GO" : project.gates.G7?.status === "GO" ? "IN_PROGRESS" : "LOCKED",
            recycleCount: 0,
            executed: Boolean(g8 && g8.status !== "LOCKED"),
            updatedAt: project.updatedAt,
        };
        if (project.gates.G7B.status === "IN_PROGRESS") project.activeGate = "G7B";
    }
    return project;
}

export const SOURCE_MODE_LABELS: Record<DramaSourceMode, string> = {
    original: "原创立项",
    novel: "小说改编",
    script: "参考剧本",
    video: "参考视频",
};

export interface GateRecord {
    id: GateId;
    label: string;
    phase: string;
    status: GateStatus;
    recycleCount: number;
    executed?: boolean;
    validationPassed?: boolean;
    updatedAt: string;
    note?: string;
}

export interface RecycleTicket {
    status?: "OPEN" | "REVALIDATED";
    revalidatedAt?: string;
    approval?: { approver: string; note: string; approvedAt: string };
    id: string;
    fromGate: GateId;
    targetGate: GateId;
    category: string;
    reason: string;
    createdAt: string;
}

export interface ValidationRunSummary {
    id: string;
    kind: ValidationKind;
    targetPath: string;
    exitCode: number;
    passed: boolean;
    executedAt: string;
    command: string;
    report: unknown;
    stdout: string;
    stderr: string;
}

export type DramaTrack = "S" | "J";

export interface DramaMediaVersion {
    version: string;
    filePath: string;
    isPlaceholder: boolean;
    note?: string;
    createdAt: string;
}

export interface DramaMediaAsset {
    id: string;
    name: string;
    kind: "image" | "video" | "audio";
    track: DramaTrack;
    currentVersion: string;
    filePath: string;
    isPlaceholder: boolean;
    canvasNodeId?: string;
    versions: DramaMediaVersion[];
    updatedAt: string;
}

export interface DramaProjectState {
    id: string;
    name: string;
    sourceMode: DramaSourceMode;
    tier: DramaTier;
    direction?: string;
    episodeCount?: number;
    reconcileScript?: boolean;
    specialApprover?: string;
    genre: string;
    logline: string;
    canonVersion: string;
    activeGate: GateId;
    upstreamReadOnly: boolean;
    d3Enabled: boolean;
    d3SpendAuthorized: boolean;
    d3Track?: DramaTrack;
    d3ShotDuration?: 15 | 30;
    references?: Partial<Record<DramaTrack, DramaReference[]>>;
    d3Canvases?: Partial<Record<DramaTrack, string>>;
    d3CanvasId?: string;
    mediaAssets?: DramaMediaAsset[];
    totalRecycleCount: number;
    gates: Record<GateId, GateRecord>;
    recycleTickets: RecycleTicket[];
    lastValidation?: ValidationRunSummary;
    createdAt: string;
    updatedAt: string;
}

export interface DramaProjectFileItem {
    isPlaceholder: boolean;
    path: string;
    name: string;
    directory: string;
    readOnly: boolean;
    size: number;
    updatedAt: string;
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
    const resp = await fetch(url, {
        ...init,
        headers: {
            "content-type": "application/json",
            ...(init?.headers ?? {}),
        },
    });
    const data = await resp.json().catch(() => ({ ok: false, error: { message: `HTTP ${resp.status}` } }));
    if (!resp.ok || data?.ok === false) {
        const message = data?.error?.message ?? data?.error ?? `请求失败 (${resp.status})`;
        throw new Error(String(message));
    }
    if (data?.project?.gates) normalizeDramaProject(data.project as DramaProjectState);
    if (Array.isArray(data?.projects)) {
        for (const item of data.projects) {
            if (item?.gates) normalizeDramaProject(item as DramaProjectState);
        }
    }
    return data as T;
}

export interface AvailableTextModel {
    channelId: string;
    channelName: string;
    groupId: string;
    groupName: string;
    model: string;
    scriptId: string;
}

export function listDramaProjects() {
    return requestJson<{ ok: true; workspaceRoot: string; projects: DramaProjectState[] }>("/api/drama/projects");
}

export function createDramaProject(payload: {
    name: string;
    sourceMode: DramaSourceMode;
    tier: DramaTier;
    sourceText?: string;
}) {
    return requestJson<{ ok: true; project: DramaProjectState; files: DramaProjectFileItem[] }>("/api/drama/projects", {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export function listDramaTextModels() {
    return requestJson<{ ok: true; models: AvailableTextModel[] }>("/api/drama/text-models");
}

export function extractDramaSummary(
    projectId: string,
    payload: {
        groupId: string;
        model: string;
        scriptId: string;
        text?: string;
        filePath?: string;
    },
) {
    return requestJson<{
        ok: true;
        project: DramaProjectState;
        files: DramaProjectFileItem[];
        summary: { genre: string; logline: string; hooks: string[]; characters: string[] };
    }>(`/api/drama/projects/${encodeURIComponent(projectId)}/extract-summary`, {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export function getDramaProject(projectId: string) {
    return requestJson<{ ok: true; project: DramaProjectState; files: DramaProjectFileItem[] }>(
        `/api/drama/projects/${encodeURIComponent(projectId)}`,
    );
}

export function runDramaGateStep(
    projectId: string,
    gate: GateId,
    payload: {
        episodeCount?: number;
        specialApprover?: string;
        confirmScript?: boolean;
        acceptDraft?: boolean;
        model?: { groupId: string; model: string; scriptId: string };
        track?: "J" | "S";
        shotDuration?: 15 | 30;
    },
) {
    return requestJson<{
        ok: true;
        gate: GateId;
        outputFile: string;
        summary: string;
        project: DramaProjectState;
        files: DramaProjectFileItem[];
        validation?: ValidationRunSummary;
    }>(`/api/drama/projects/${encodeURIComponent(projectId)}/gates/${encodeURIComponent(gate)}/run`, {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export function autofixDramaGate(
    projectId: string,
    gate: GateId,
    payload: {
        model?: { groupId: string; model: string; scriptId: string };
        track?: "J" | "S";
        shotDuration?: 15 | 30;
    },
) {
    return requestJson<{
        ok: true;
        gate: GateId;
        outputFile: string;
        summary: string;
        project: DramaProjectState;
        files: DramaProjectFileItem[];
        validation?: ValidationRunSummary;
    }>(`/api/drama/projects/${encodeURIComponent(projectId)}/gates/${encodeURIComponent(gate)}/autofix`, {
        method: "POST",
        body: JSON.stringify(payload),
    });
}

export function transitionDramaGate(
    projectId: string,
    gate: GateId,
    payload: {
        action: "start" | "go" | "recycle" | "unfreeze";
    direction?: string;
        note?: string;
        targetGate?: GateId;
        category?: string;
        approver?: string;
    },
) {
    return requestJson<{ ok: true; project: DramaProjectState; files: DramaProjectFileItem[] }>(
        `/api/drama/projects/${encodeURIComponent(projectId)}/gates/${encodeURIComponent(gate)}/transition`,
        {
            method: "POST",
            body: JSON.stringify(payload),
        },
    );
}

export function readDramaFile(projectId: string, filePath: string) {
    return requestJson<{ ok: true; file: { path: string; content: string; base: string; readOnly: boolean } }>(
        `/api/drama/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(filePath)}`,
    );
}

export function writeDramaFile(projectId: string, filePath: string, content: string, base: string) {
    return requestJson<{ ok: true; saved: { path: string; savedAt: string } }>(
        `/api/drama/projects/${encodeURIComponent(projectId)}/files`,
        {
            method: "PUT",
            body: JSON.stringify({ path: filePath, content, base }),
        },
    );
}

export function runDramaValidator(
    projectId: string,
    payload: { kind: ValidationKind; targetPath?: string; tier?: DramaTier; track?: "J" | "S"; maxShotDuration?: number },
) {
    return requestJson<{ ok: true; validation: ValidationRunSummary; project: DramaProjectState }>(
        `/api/drama/projects/${encodeURIComponent(projectId)}/validate`,
        {
            method: "POST",
            body: JSON.stringify(payload),
        },
    );
}

export function bindD3Canvas(projectId: string, canvasId: string, track: DramaTrack, previous: string | null) {
    return requestJson<{ ok: true; project: DramaProjectState }>(
        `/api/drama/projects/${encodeURIComponent(projectId)}/d3/canvas`,
        { method: "POST", body: JSON.stringify({ canvasId, track, previous }) },
    );
}

export function setD3SpendAuthorization(projectId: string, authorized: boolean) {
    return requestJson<{ ok: true; project: DramaProjectState }>(
        `/api/drama/projects/${encodeURIComponent(projectId)}/d3/authorize`,
        {
            method: "POST",
            body: JSON.stringify({ authorized }),
        },
    );
}

export function setD3Track(projectId: string, track: "S" | "J") {
    return requestJson<{ ok: true; project: DramaProjectState }>(
        `/api/drama/projects/${encodeURIComponent(projectId)}/d3/track`,
        {
            method: "POST",
            body: JSON.stringify({ track }),
        },
    );
}

export function saveReferences(project: DramaProjectState, track: DramaTrack, assets: DramaReference[]) {
    return requestJson<{ ok: true; project: DramaProjectState }>(
        `/api/drama/projects/${encodeURIComponent(project.id)}/d3/assets`,
        { method: "POST", body: JSON.stringify({ track, base: project.references?.[track] ?? [], assets }) },
    );
}
