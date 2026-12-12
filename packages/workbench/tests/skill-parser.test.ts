import test from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { parseSkillArchiveBytes, parseSkillEntries, parseSkillFrontmatter, slugifySkillName } from "../src/lib/agent/skill-parser.ts";

test("parseSkillFrontmatter parses standard YAML frontmatter and body", () => {
    const md = `---
name: storyboard-pro
description: "将剧本转为竖屏分镜与画布出图提示词"
---

# 分镜专家

先拆解场景，再调用画布生图工具。`;

    const parsed = parseSkillFrontmatter(md);
    assert.equal(parsed.name, "storyboard-pro");
    assert.equal(parsed.description, "将剧本转为竖屏分镜与画布出图提示词");
    assert.match(parsed.body, /# 分镜专家/);
});

test("parseSkillEntries strips single root folder and filters binary/junk files", () => {
    const result = parseSkillEntries([
        { path: "my-skill/SKILL.md", bytes: strToU8("---\nname: 角色三视图\ndescription: 生成角色设定图\n---\n按三视图模板生图") },
        { path: "my-skill/references/prompt.md", bytes: strToU8("正面、侧面、背面") },
        { path: "my-skill/.DS_Store", bytes: new Uint8Array([0, 1, 2]) },
        { path: "my-skill/assets/sample.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a]) },
    ], { sourceType: "folder", sourceName: "my-skill" });

    assert.equal(result.skills.length, 1);
    assert.equal(result.skills[0].name, "角色三视图");
    assert.equal(result.skills[0].slug, slugifySkillName("角色三视图"));
    assert.equal(result.skills[0].files.length, 2);
    assert.equal(result.skills[0].files[0].path, "references/prompt.md");
    assert.equal(result.skills[0].files[1].path, "SKILL.md");
    assert.equal(result.skippedFiles, 1);
});

test("parseSkillArchiveBytes unpacks zip and supports multi-skill bundles", async () => {
    const archive = zipSync({
        "bundle/skill-a/SKILL.md": strToU8("---\nname: Skill A\ndescription: First skill\n---\nDo A"),
        "bundle/skill-b/SKILL.md": strToU8("---\nname: Skill B\ndescription: Second skill\n---\nDo B"),
        "bundle/skill-b/templates/shot.txt": strToU8("Shot template"),
    });

    const result = await parseSkillArchiveBytes(archive, "bundle.zip");
    assert.equal(result.skills.length, 2);
    assert.deepEqual(result.skills.map((item) => item.name).sort(), ["Skill A", "Skill B"]);
    const skillB = result.skills.find((item) => item.name === "Skill B")!;
    assert.equal(skillB.files.length, 2);
});

test("parseSkillArchiveBytes rejects unsupported formats", async () => {
    await assert.rejects(
        () => parseSkillArchiveBytes(strToU8("plain text"), "notes.rar"),
        /仅支持/,
    );
});
