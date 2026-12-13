export function buildTimeSlots(duration: 15 | 30): string[] {
    return duration === 30
        ? ["0.0–6.0秒", "6.0–12.0秒", "12.0–18.0秒", "18.0–24.0秒", "24.0–30.0秒"]
        : ["0.0–3.0秒", "3.0–6.0秒", "6.0–9.0秒", "9.0–12.0秒", "12.0–15.0秒"];
}

export function d3TrackSubDir(track: "S" | "J"): string {
    return track === "S" ? "08-AI制作衔接/轨道S-Seedance" : "08-AI制作衔接/轨道J-长包";
}

export function firstPromptPath(files: readonly { path: string }[], track: "S" | "J") {
    for (const root of [d3TrackSubDir(track), "08-AI制作衔接"]) {
        for (const duration of [15, 30] as const) {
            const path = `${root}/镜头1-${duration}秒/视频生成提示词.md`;
            if (files.some(file => file.path === path)) return { path, duration };
        }
    }
}

export interface DramaReference {
    file: string;
    prompt: string;
    match: string;
}

export function validReferences(value: unknown): value is DramaReference[] {
    if (!Array.isArray(value)) return false;
    const files = new Set<string>();
    for (const row of value) {
        if (!row || typeof row !== "object" || typeof row.file !== "string" ||
            !/^[^\\/:：@\s]+\.(png|webp|jpe?g)$/iu.test(row.file) ||
            typeof row.prompt !== "string" || !row.prompt.trim() ||
            typeof row.match !== "string" || row.match !== row.match.trim() ||
            files.has(row.file)) return false;
        files.add(row.file);
    }
    return true;
}
