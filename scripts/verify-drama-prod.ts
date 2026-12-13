// 生产验证（隔离样本）：不丢稿、不串项目、不误消费。
// 直接调用 app/packages/server/src/drama 的真实实现，工作区指向本目录下的临时样本根。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DramaWorkspaceStore, resolveDramaWorkspaceRoot } from "../packages/server/src/drama/workspace.ts";
import { metadata } from "../packages/server/src/drama/revisions.ts";
import { checkCanvasSpend } from "../packages/server/src/drama/canvas-spend.ts";
import { requireD3Spend } from "../packages/server/src/drama/spend.ts";
import { DramaGateError } from "../packages/server/src/drama/gates.ts";

const here = dirname(fileURLToPath(import.meta.url));
process.env.SHORT_DRAMA_WORKSPACE_DIR = here;   // 任何走 resolveDramaWorkspaceRoot() 的代码都被钉在本目录

const results = [];
const check = (name, fn) => async () => {
    try {
        await fn();
        results.push(`PASS  ${name}`);
    } catch (err) {
        results.push(`FAIL  ${name}\n      ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
    }
};

// ---- 夹具 ----
function sandbox() {
    const root = mkdtempSync(join(tmpdir(), "drama-prod-"));
    return { root, store: new DramaWorkspaceStore(root) };
}
const SCRIPT = (marker) => `# 第 1 集 剧本原文\n\n${marker}：陆沉在矿洞挥镐，火晶岩炸出金光。\n\n# 第 2 集 剧本原文\n\n${marker}：陆沉把火晶岩塞进矿袋。\n`;

async function createProject(store, name, overrides = {}) {
    const project = await store.createProject({ name, sourceMode: "original", tier: "1min" });
    await store.writeProjectFile(project.id, "04-剧本正文/剧本正文.md", SCRIPT(name), "editor", { source: "quiet" });
    return await store.getProject(project.id);
}

async function armD3(store, id) {
    const project = await store.getProject(id);
    for (const gate of ["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G7B", "G8"]) {
        project.gates[gate].status = "GO";
    }
    project.gates.G8.status = "IN_PROGRESS";
    project.d3Enabled = true;
    project.d3SpendAuthorized = true;
    project.d3Track = "J";
    await store.saveProject(project);
    return project;
}

// 假 FsStorage：只满足 checkCanvasSpend 的 read 签名。
function fakeStorage(docs) {
    return {
        read: async (table, key) => {
            const value = docs[`${table}/${key}`];
            return value === undefined ? undefined : { key, value };
        },
    };
}

const { root, store } = sandbox();
console.log(`[prod-verify] 隔离工作区: ${root}`);
console.log(`[prod-verify] resolveDramaWorkspaceRoot() -> ${resolveDramaWorkspaceRoot()}`);
assert.equal(resolveDramaWorkspaceRoot(), here, "环境变量必须把工作区钉在隔离目录");

// ---------------------------------------------------------------------------
const notLost = check("不丢稿：多集写入、锁定集保护、版本可回溯、快照保留前稿", async () => {
    const project = await createProject(store, "乙-不丢稿");
    const dir = store.getProjectDir(project.id);
    const file = join(dir, "04-剧本正文/剧本正文.md");

    for (let round = 1; round <= 5; round += 1) {
        const current = await store.readProjectFile(project.id, "04-剧本正文/剧本正文.md");
        const next = current.content.replace(/第 (\d+) 轮改动/g, "") + `\n\n第 ${round} 轮改动：陆沉回头。\n`;
        await store.writeProjectFile(project.id, "04-剧本正文/剧本正文.md", next, "editor", { source: "编辑" });
        const after = readFileSync(file, "utf8");
        assert.ok(after.includes(`第 ${round} 轮改动`), `第 ${round} 轮写入丢失`);
        assert.ok(after.includes("第 2 集 剧本原文"), `第 ${round} 轮把其它集写没了`);
    }

    const meta = await metadata(dir);
    // 建项目时的初始正文写入也算 1 条，之后每轮 1 条。
    assert.equal(meta.history.length, 6, `版本记录应有 6 条，实际 ${meta.history.length}`);
    const snapFolder = join(dir, "04-剧本正文/.snapshots");
    const snaps = meta.history.map(item => join(snapFolder, item.id + ".json"));
    assert.ok(snaps.every(existsSync), "版本快照文件缺失");
    for (const [i, snap] of snaps.entries()) {
        const record = JSON.parse(readFileSync(snap, "utf8"));
        assert.equal(typeof record.before, "string");
        assert.equal(typeof record.after, "string");
        assert.ok(Array.isArray(record.numbers), `快照 ${i} 缺少受影响集号`);
    }
    // 建项目时那次写入的快照：写入前正文为空
    const seed = JSON.parse(readFileSync(snaps[snaps.length - 1], "utf8"));
    assert.equal(seed.before.trim(), "", "建项目快照应记录空正文");
    assert.ok(seed.after.includes("第 2 集 剧本原文"), "建项目快照的 after 应含完整正文");
    // 第 1 轮改动的快照：写入前已含建项目的正文，写入后含本轮改动
    const round1 = JSON.parse(readFileSync(snaps[snaps.length - 2], "utf8"));
    assert.ok(round1.before.includes("第 2 集 剧本原文"), "第 1 轮快照应保留此前的正文");
    assert.ok(!round1.before.includes("第 2 轮改动"), "第 1 轮快照不应包含后续改动");
    assert.ok(round1.after.includes("第 1 轮改动"), "第 1 轮快照应记录本轮写入结果");

    // 锁定第 2 集后，任何改动第 2 集内容的写入都必须被拒且不落盘
    meta.locked = [2];
    writeFileSync(join(dir, ".desk.json"), JSON.stringify(meta));
    const before = readFileSync(file, "utf8");
    await assert.rejects(
        store.writeProjectFile(project.id, "04-剧本正文/剧本正文.md", before.replace("塞进矿袋", "扔进矿洞"), "editor", { source: "编辑" }),
        (err) => err instanceof DramaGateError && err.code === "LOCKED",
        "锁定集被改写应报 LOCKED",
    );
    assert.equal(readFileSync(file, "utf8"), before, "锁定集拒绝后正文必须一字未动");
});

// ---------------------------------------------------------------------------
const noCross = check("不串项目：两个项目读写互不影响，路径越界被拒", async () => {
    const a = await createProject(store, "甲-项目");
    const b = await createProject(store, "乙-项目");
    assert.notEqual(a.id, b.id);

    const aFile = join(store.getProjectDir(a.id), "04-剧本正文/剧本正文.md");
    const bFile = join(store.getProjectDir(b.id), "04-剧本正文/剧本正文.md");
    const bBefore = readFileSync(bFile, "utf8");

    const aContent = await store.readProjectFile(a.id, "04-剧本正文/剧本正文.md");
    assert.ok(aContent.content.includes("甲-项目"), "甲项目读到了别的项目内容");
    await store.writeProjectFile(a.id, "04-剧本正文/剧本正文.md", aContent.content + "\n\n甲项目追加的一行。\n", "editor", { source: "编辑" });

    assert.ok(readFileSync(aFile, "utf8").includes("甲项目追加的一行"), "甲项目写入未生效");
    assert.equal(readFileSync(bFile, "utf8"), bBefore, "甲项目写入污染了乙项目");

    const bContent = await store.readProjectFile(b.id, "04-剧本正文/剧本正文.md");
    assert.ok(bContent.content.includes("乙-项目"), "乙项目读到了甲项目内容");
    assert.ok(!bContent.content.includes("甲项目追加的一行"), "乙项目读到了甲项目的追加内容");

    // 路径越界必须被拒
    // 注："../x" 与 "/x" 会被先剥掉前导斜杠/归一化，最终仍落在本项目的某个相对路径上，属于项目内读写；
    // 真正的越界判定是靠 resolve 之后的 isUnder(projectDir)，见 fileReview 场景。
    for (const bad of ["../../etc/passwd", "04-剧本正文/../../../escape.md", "04-剧本正文/../..//x.md"]) {
        await assert.rejects(
            store.readProjectFile(a.id, bad),
            (err) => err instanceof DramaGateError && err.code === "INVALID_PATH",
            `越界路径应被拒: ${bad}`,
        );
    }
    // 只含 ".." 的段被拦下
    await assert.rejects(
        store.readProjectFile(a.id, "04-剧本正文/../../x.md"),
        (err) => err instanceof DramaGateError && err.code === "INVALID_PATH",
        "含 .. 段的路径应被拒",
    );
    // 项目 ID 里的路径穿越
    assert.throws(() => store.getProjectDir("../other"), (err) => err.code === "INVALID_PROJECT_ID");
    // 跨项目的 Canvas 授权：甲已授权，乙未授权，乙的画布不得借用甲的授权
    await armD3(store, a.id);
    const bProject = await store.getProject(b.id);
    assert.equal(bProject.d3SpendAuthorized, false, "新项目默认不应带消费授权");
});

// ---------------------------------------------------------------------------
const noSpend = check("不误消费：未授权拒绝、撤销后立即生效、画布授权按项目归属隔离", async () => {
    const { store: s2 } = sandbox();
    const p = await createProject(s2, "丙-消费");

    // 1. 全新项目：D3 未启动、未授权 -> 拒
    await assert.rejects(requireD3Spend(s2, p.id), (err) => err.code === "D3_SPEND_LOCKED", "未授权项目应被拒");

    // 2. 只有 d3Enabled 没有授权 -> 仍拒
    let state = await s2.getProject(p.id);
    for (const g of ["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G7B"]) state.gates[g].status = "GO";
    state.gates.G8.status = "IN_PROGRESS";
    state.d3Enabled = true;
    state.d3SpendAuthorized = false;
    await s2.saveProject(state);
    await assert.rejects(requireD3Spend(s2, p.id), (err) => err.code === "D3_SPEND_LOCKED", "只开 D3 未授权应被拒");

    // 3. 全绿放行
    await armD3(s2, p.id);
    await requireD3Spend(s2, p.id);   // 不抛即通过

    // 4. 撤销授权后立即拒（派发前重读，不缓存）
    state = await s2.getProject(p.id);
    state.d3SpendAuthorized = false;
    await s2.saveProject(state);
    await assert.rejects(requireD3Spend(s2, p.id), (err) => err.code === "D3_SPEND_LOCKED", "撤销授权后必须立即拒绝");

    // 5. G7B 未放行 -> 拒
    state.d3SpendAuthorized = true;
    state.gates.G7B.status = "IN_PROGRESS";
    await s2.saveProject(state);
    await assert.rejects(requireD3Spend(s2, p.id), (err) => err.code === "D3_SPEND_LOCKED", "G7B 未放行应被拒");

    // 6. G8 升级 -> 拒
    state.gates.G7B.status = "GO";
    state.gates.G8.status = "ESCALATED";
    await s2.saveProject(state);
    await assert.rejects(requireD3Spend(s2, p.id), (err) => err.code === "D3_SPEND_LOCKED", "G8 升级后应被拒");

    // 7. 画布授权走项目归属：已绑定且已授权的画布放行
    await armD3(s2, p.id);
    const project = await s2.getProject(p.id);
    project.d3Canvases = { J: "canvas-J" };
    await s2.saveProject(project);
    // checkCanvasSpend 自己在内部构造 store，因此把全局工作区切到 s2
    const prevRoot = process.env.SHORT_DRAMA_WORKSPACE_DIR;
    process.env.SHORT_DRAMA_WORKSPACE_DIR = s2.rootDir;
    try {
        await checkCanvasSpend(fakeStorage({}), { page: "canvas", projectId: "canvas-J", nodeId: "drama-d3-video-1" });

        // 8. 未关联任何项目的短剧画布 -> 拒
        await assert.rejects(
            checkCanvasSpend(fakeStorage({}), { page: "canvas", projectId: "canvas-孤儿", nodeId: "drama-asset-x" }),
            (err) => err.message.includes("尚未正确关联"),
            "孤儿短剧节点应被拒",
        );
        // 9. 普通画布（无短剧痕迹）-> 放行
        await checkCanvasSpend(fakeStorage({ "projects/plain": { title: "普通画布", nodes: [{ id: "text-1" }] } }),
            { page: "canvas", projectId: "plain", nodeId: "text-1" });
        // 10. 授权撤销后，已绑定画布立即拒
        const revoked = await s2.getProject(p.id);
        revoked.d3SpendAuthorized = false;
        await s2.saveProject(revoked);
        await assert.rejects(
            checkCanvasSpend(fakeStorage({}), { page: "canvas", projectId: "canvas-J", nodeId: "drama-d3-video-1" }),
            (err) => err.message.includes("消费授权"),
            "撤销授权后画布任务应被拒",
        );
    } finally {
        process.env.SHORT_DRAMA_WORKSPACE_DIR = prevRoot;
    }
});

// ---------------------------------------------------------------------------
const corruptSafe = check("不误消费补充：损坏项目不拖垮列表，缺字段状态按需补全", async () => {
    const { store: s3, root: r3 } = sandbox();
    const good = await createProject(s3, "丁-正常");
    // 伪造一个坏目录：有状态文件但不是合法 JSON
    const badDir = join(r3, "broken-project");
    mkdirSync(badDir, { recursive: true });
    writeFileSync(join(badDir, ".drama-studio.json"), "{ not json");

    const list = await s3.listProjects();
    assert.ok(list.some(p => p.id === good.id), "正常项目应出现在列表");
    assert.ok(!list.some(p => p.id === "broken-project"), "损坏项目不应出现在列表");
    await assert.rejects(s3.getProject("broken-project"), (err) => err.code === "PROJECT_NOT_FOUND" || err instanceof SyntaxError, "损坏项目读取应报错而不是返回脏数据");
});

for (const run of [notLost, noCross, noSpend, corruptSafe]) await run();
try { rmSync(root, { recursive: true, force: true }); } catch {}
console.log(results.join("\n"));
console.log(`\n${results.filter(r => r.startsWith("PASS")).length}/${results.length} 通过`);
