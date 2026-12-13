import type { DramaReference } from "@infinite-canvas/shared/drama";

export type DramaSourceMode = "original" | "novel" | "script" | "video";

export type DramaTier = "1min" | "2min";

export type DramaTrack = "S" | "J";

export type DramaMediaKind = "image" | "video" | "audio";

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
    kind: DramaMediaKind;
    track: DramaTrack;
    currentVersion: string;
    filePath: string;
    isPlaceholder: boolean;
    canvasNodeId?: string;
    versions: DramaMediaVersion[];
    updatedAt: string;
}

export type DramaShotDuration = 15 | 30;

export type GateId = "G1" | "G1A" | "G2" | "G3" | "G4" | "G5" | "G6" | "G7" | "G7B" | "G8";

export type GateStatus = "LOCKED" | "IN_PROGRESS" | "GO" | "RECYCLE" | "ESCALATED" | "SKIPPED";

export type ValidationKind = "g4" | "delivery" | "d3";

export interface GateRecord {
    id: GateId;
    label: string;
    phase: string;
    status: GateStatus;
    recycleCount: number;
    executed: boolean;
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
    d3ShotDuration?: DramaShotDuration;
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

export interface CreateDramaProjectInput {
    name: string;
    sourceMode: DramaSourceMode;
    tier?: DramaTier;
    genre?: string;
    logline?: string;
    sourceText?: string;
}

export interface AvailableTextModel {
    channelId: string;
    channelName: string;
    groupId: string;
    groupName: string;
    model: string;
    scriptId: string;
}

export interface GateTransitionInput {
    action: "start" | "go" | "recycle" | "unfreeze";
    direction?: string;
    note?: string;
    targetGate?: GateId;
    category?: string;
    approver?: string;
}
