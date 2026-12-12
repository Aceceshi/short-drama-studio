import { gunzipSync, strFromU8, unzipSync } from "fflate";
import { unpackTar } from "modern-tar";

export type AgentSkillFile = {
    path: string;
    content: string;
    bytes: number;
};

export type AgentSkill = {
    id: string;
    slug: string;
    name: string;
    description: string;
    entryFile: string;
    instructions: string;
    files: AgentSkillFile[];
    enabled: boolean;
    sourceType: "folder" | "archive";
    sourceName: string;
    skippedFiles: number;
    createdAt: string;
    updatedAt: string;
};

export type ParsedSkillPackage = Omit<AgentSkill, "id" | "enabled" | "createdAt" | "updatedAt">;

export type RawSkillEntry = {
    path: string;
    bytes: Uint8Array;
};

export type ParseSkillResult = {
    skills: ParsedSkillPackage[];
    skippedFiles: number;
};

const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 512 * 1024;
const MAX_SKILL_TOTAL_BYTES = 4 * 1024 * 1024;

const IGNORED_SEGMENTS = new Set(["__MACOSX", ".git", "node_modules", ".svn", ".hg", ".DS_Store", "Thumbs.db", "desktop.ini"]);

const TEXT_EXTENSIONS = new Set([
    ".md", ".markdown", ".mdx", ".txt", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".ini", ".cfg",
    ".xml", ".html", ".htm", ".css", ".scss", ".svg", ".csv", ".tsv", ".sql", ".graphql",
    ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx",
    ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".cpp", ".h", ".hpp", ".cs", ".php",
    ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd", ".env.example", ".prompt", ".jinja", ".jinja2", ".hbs",
]);

const TEXT_BASENAMES = new Set(["SKILL.md", "skill.md", "README.md", "README", "LICENSE", "Makefile", "Dockerfile"]);

function normalizePath(raw: string): string {
    const cleaned = raw.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "").replace(/\/+/g, "/");
    if (!cleaned || cleaned.endsWith("/")) return "";
    const parts = cleaned.split("/").filter(Boolean);
    if (!parts.length || parts.some((segment) => segment === ".." || segment === ".")) return "";
    if (parts.some((segment) => IGNORED_SEGMENTS.has(segment) || segment.startsWith("._"))) return "";
    return parts.join("/");
}

function getExtension(filePath: string): string {
    const base = filePath.split("/").pop() ?? "";
    const dot = base.lastIndexOf(".");
    return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

function isLikelyText(filePath: string, bytes: Uint8Array): boolean {
    if (bytes.byteLength > MAX_TEXT_FILE_BYTES) return false;
    const base = filePath.split("/").pop() ?? "";
    const ext = getExtension(filePath);
    const knownText = TEXT_EXTENSIONS.has(ext) || TEXT_BASENAMES.has(base);
    const probeLength = Math.min(bytes.byteLength, 4096);
    let controlCount = 0;
    for (let i = 0; i < probeLength; i++) {
        const byte = bytes[i];
        if (byte === 0) return false;
        if (byte < 7 || (byte > 14 && byte < 32)) controlCount++;
    }
    if (knownText) return true;
    return probeLength === 0 || controlCount / probeLength < 0.05;
}

function stripArchiveExtension(filename: string): string {
    return filename.replace(/\.(tar\.gz|tgz|tar|zip|skill)$/i, "").trim();
}

export function slugifySkillName(input: string): string {
    const normalized = input
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, "-")
        .replace(/[^\p{L}\p{N}-]+/gu, "")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "");
    return normalized || "custom-skill";
}

function unquoteYamlValue(raw: string): string {
    const trimmed = raw.trim();
    if ((trimmed.startsWith("\"") && trimmed.endsWith("\"")) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed;
}

export function parseSkillFrontmatter(markdown: string): { name?: string; description?: string; body: string } {
    const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    if (!normalized.startsWith("---\n")) {
        return { body: normalized.trim() };
    }
    const endMarker = normalized.indexOf("\n---", 4);
    if (endMarker === -1) {
        return { body: normalized.trim() };
    }
    const afterEnd = endMarker + 4;
    if (afterEnd < normalized.length && normalized[afterEnd] !== "\n") {
        return { body: normalized.trim() };
    }
    const yamlBlock = normalized.slice(4, endMarker);
    const body = normalized.slice(afterEnd).trim();
    const lines = yamlBlock.split("\n");
    const fields: Record<string, string> = {};

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
        if (!match) continue;
        const key = match[1].toLowerCase();
        const rest = match[2].trim();
        if (rest === "|" || rest === ">" || rest === "|-" || rest === ">-") {
            const blockLines: string[] = [];
            while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
                i++;
                blockLines.push(lines[i].replace(/^\s{2}/, ""));
            }
            fields[key] = blockLines.join(rest.startsWith(">") ? " " : "\n").trim();
        } else if (rest) {
            fields[key] = unquoteYamlValue(rest);
        }
    }

    return {
        name: fields.name || undefined,
        description: fields.description || undefined,
        body,
    };
}

function extractFallbackDescription(body: string): string {
    const lines = body.split("\n").map((line) => line.trim());
    for (const line of lines) {
        if (!line || line.startsWith("#") || line.startsWith("```") || line.startsWith("---")) continue;
        const cleaned = line.replace(/^[-*>\d.\s]+/, "").trim();
        if (cleaned) return cleaned.slice(0, 160);
    }
    return "自定义技能包";
}

function extractHeadingName(body: string): string | undefined {
    const match = /^#\s+(.+)$/m.exec(body);
    return match ? match[1].trim() : undefined;
}

function stripSingleRootDirectory(entries: RawSkillEntry[]): { entries: RawSkillEntry[]; rootName?: string } {
    if (!entries.length) return { entries };
    const firstSegments = new Set(entries.map((entry) => {
        const idx = entry.path.indexOf("/");
        return idx === -1 ? "" : entry.path.slice(0, idx);
    }));
    if (firstSegments.size === 1) {
        const [root] = firstSegments;
        if (root) {
            return {
                rootName: root,
                entries: entries.map((entry) => ({
                    path: entry.path.slice(root.length + 1),
                    bytes: entry.bytes,
                })).filter((entry) => Boolean(entry.path)),
            };
        }
    }
    return { entries };
}

function buildSingleSkillPackage(
    entries: RawSkillEntry[],
    fallbackName: string,
    sourceType: "folder" | "archive",
    sourceName: string,
): { skill: ParsedSkillPackage; skippedFiles: number } {
    const files: AgentSkillFile[] = [];
    let skippedFiles = 0;
    let totalBytes = 0;

    const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
    for (const entry of sorted) {
        if (!isLikelyText(entry.path, entry.bytes)) {
            skippedFiles++;
            continue;
        }
        if (totalBytes + entry.bytes.byteLength > MAX_SKILL_TOTAL_BYTES) {
            skippedFiles++;
            continue;
        }
        const content = strFromU8(entry.bytes);
        files.push({ path: entry.path, content, bytes: entry.bytes.byteLength });
        totalBytes += entry.bytes.byteLength;
    }

    if (!files.length) {
        throw new Error("未找到可读取的文本或 Markdown 技能文件。");
    }

    const entryFile =
        files.find((file) => file.path.toLowerCase() === "skill.md")
        ?? files.find((file) => file.path.toLowerCase() === "readme.md")
        ?? files.find((file) => !file.path.includes("/") && file.path.toLowerCase().endsWith(".md"))
        ?? files.find((file) => file.path.toLowerCase().endsWith(".md"));

    if (!entryFile) {
        throw new Error("技能包中缺少 SKILL.md 或 Markdown 说明文件。");
    }

    const parsed = parseSkillFrontmatter(entryFile.content);
    const name = parsed.name || extractHeadingName(parsed.body) || fallbackName || "未命名技能";
    const description = parsed.description || extractFallbackDescription(parsed.body);

    return {
        skill: {
            slug: slugifySkillName(name),
            name,
            description,
            entryFile: entryFile.path,
            instructions: parsed.body || entryFile.content.trim(),
            files,
            sourceType,
            sourceName,
            skippedFiles,
        },
        skippedFiles,
    };
}

export function parseSkillEntries(
    rawEntries: RawSkillEntry[],
    options: { sourceType: "folder" | "archive"; sourceName: string },
): ParseSkillResult {
    const cleaned = rawEntries
        .map((entry) => ({ path: normalizePath(entry.path), bytes: entry.bytes }))
        .filter((entry) => Boolean(entry.path));

    if (!cleaned.length) {
        throw new Error("上传的内容为空，未找到有效文件。");
    }

    const { entries, rootName } = stripSingleRootDirectory(cleaned);
    const hasRootSkillMd = entries.some((entry) => entry.path.toLowerCase() === "skill.md");

    if (!hasRootSkillMd) {
        // 检查是否为多技能合集目录（每个一级子目录包含独立的 SKILL.md）
        const groups = new Map<string, RawSkillEntry[]>();
        for (const entry of entries) {
            const slash = entry.path.indexOf("/");
            if (slash === -1) continue;
            const folder = entry.path.slice(0, slash);
            const rest = entry.path.slice(slash + 1);
            if (!rest) continue;
            const list = groups.get(folder) ?? [];
            list.push({ path: rest, bytes: entry.bytes });
            groups.set(folder, list);
        }

        const multiSkillFolders = [...groups.entries()].filter(([, list]) =>
            list.some((entry) => entry.path.toLowerCase() === "skill.md"),
        );

        if (multiSkillFolders.length >= 1) {
            const skills: ParsedSkillPackage[] = [];
            let skippedFiles = 0;
            for (const [folderName, list] of multiSkillFolders) {
                const built = buildSingleSkillPackage(list, folderName, options.sourceType, options.sourceName);
                skills.push(built.skill);
                skippedFiles += built.skippedFiles;
            }
            return { skills, skippedFiles };
        }
    }

    const fallbackName = rootName || stripArchiveExtension(options.sourceName) || "自定义技能";
    const built = buildSingleSkillPackage(entries, fallbackName, options.sourceType, options.sourceName);
    return { skills: [built.skill], skippedFiles: built.skippedFiles };
}

export async function parseSkillArchiveBytes(bytes: Uint8Array, filename: string): Promise<ParseSkillResult> {
    if (bytes.byteLength === 0) {
        throw new Error("压缩包为空，无法解析。");
    }
    if (bytes.byteLength > MAX_ARCHIVE_BYTES) {
        throw new Error("压缩包体积超过 25MB 上限，请精简后再上传。");
    }

    const lower = filename.toLowerCase();
    const isZipMagic = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    const isGzipMagic = bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

    const rawEntries: RawSkillEntry[] = [];

    try {
        if (isZipMagic || lower.endsWith(".zip") || lower.endsWith(".skill")) {
            const unzipped = unzipSync(bytes);
            for (const [entryPath, data] of Object.entries(unzipped)) {
                if (entryPath.endsWith("/")) continue;
                rawEntries.push({ path: entryPath, bytes: data });
            }
        } else if (isGzipMagic || lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
            const tarBytes = gunzipSync(bytes);
            const unpacked = await unpackTar(tarBytes);
            for (const item of unpacked) {
                if (item.header.type !== "file" || !item.data) continue;
                rawEntries.push({ path: item.header.name, bytes: item.data });
            }
        } else if (lower.endsWith(".tar")) {
            const unpacked = await unpackTar(bytes);
            for (const item of unpacked) {
                if (item.header.type !== "file" || !item.data) continue;
                rawEntries.push({ path: item.header.name, bytes: item.data });
            }
        } else {
            throw new Error("仅支持 .zip、.skill、.tar、.tar.gz、.tgz 格式的技能压缩包。");
        }
    } catch (error) {
        if (error instanceof Error && error.message.startsWith("仅支持")) throw error;
        throw new Error("压缩包解析失败，请确认文件完整且未加密。");
    }

    return parseSkillEntries(rawEntries, { sourceType: "archive", sourceName: filename });
}

export async function parseSkillArchiveFile(file: File): Promise<ParseSkillResult> {
    const buffer = await file.arrayBuffer();
    return parseSkillArchiveBytes(new Uint8Array(buffer), file.name);
}

export async function parseSkillFolderFiles(files: readonly File[]): Promise<ParseSkillResult> {
    if (!files.length) {
        throw new Error("未选择任何文件夹内容。");
    }
    const rawEntries: RawSkillEntry[] = [];
    let inferredRoot = "";
    for (const file of files) {
        const relativePath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        if (!inferredRoot && relativePath.includes("/")) {
            inferredRoot = relativePath.split("/")[0];
        }
        const buffer = await file.arrayBuffer();
        rawEntries.push({ path: relativePath, bytes: new Uint8Array(buffer) });
    }
    return parseSkillEntries(rawEntries, {
        sourceType: "folder",
        sourceName: inferredRoot || "上传文件夹",
    });
}

type FileSystemEntryLike = {
    isFile: boolean;
    isDirectory: boolean;
    name: string;
    fullPath?: string;
    file?: (resolve: (file: File) => void, reject: (error: unknown) => void) => void;
    createReader?: () => { readEntries: (resolve: (entries: FileSystemEntryLike[]) => void, reject: (error: unknown) => void) => void };
};

async function collectFromEntry(entry: FileSystemEntryLike, prefix: string, output: RawSkillEntry[]): Promise<void> {
    const nextPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isFile && entry.file) {
        const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject));
        const buffer = await file.arrayBuffer();
        output.push({ path: nextPath, bytes: new Uint8Array(buffer) });
        return;
    }
    if (entry.isDirectory && entry.createReader) {
        const reader = entry.createReader();
        while (true) {
            const batch = await new Promise<FileSystemEntryLike[]>((resolve, reject) => reader.readEntries(resolve, reject));
            if (!batch.length) break;
            for (const child of batch) {
                await collectFromEntry(child, nextPath, output);
            }
        }
    }
}

export async function parseDroppedSkillData(dataTransfer: DataTransfer): Promise<ParseSkillResult> {
    const items = Array.from(dataTransfer.items ?? []);
    const entries: FileSystemEntryLike[] = [];
    for (const item of items) {
        const entry = item.webkitGetAsEntry?.() as FileSystemEntryLike | null | undefined;
        if (entry) entries.push(entry);
    }

    if (entries.length === 1 && entries[0].isFile) {
        const file = dataTransfer.files[0];
        if (file && /\.(zip|skill|tar|tar\.gz|tgz)$/i.test(file.name)) {
            return parseSkillArchiveFile(file);
        }
    }

    if (entries.some((entry) => entry.isDirectory)) {
        const collected: RawSkillEntry[] = [];
        for (const entry of entries) {
            await collectFromEntry(entry, "", collected);
        }
        const rootName = entries.length === 1 ? entries[0].name : "拖入文件夹";
        return parseSkillEntries(collected, { sourceType: "folder", sourceName: rootName });
    }

    const files = Array.from(dataTransfer.files ?? []);
    if (files.length === 1 && /\.(zip|skill|tar|tar\.gz|tgz)$/i.test(files[0].name)) {
        return parseSkillArchiveFile(files[0]);
    }
    return parseSkillFolderFiles(files);
}
