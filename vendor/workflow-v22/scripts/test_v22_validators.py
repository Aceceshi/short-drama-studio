#!/usr/bin/env python3
"""Unit tests for Short Drama Workflow v2.2 validators (check_g4_v22 & check_d3_package)."""

from __future__ import annotations

import pathlib
import tempfile
import unittest

import check_d3_package as d3
import check_g4_v22 as g4


def _make_valid_episode(ep_num: int, speaker: str = "苏棠") -> str:
    lines = [
        f"## 第{ep_num}集",
        f"{ep_num}-1 夜 内 档案馆修复室",
        f"人物：{speaker} 程野",
    ]
    for i in range(7):
        lines.append(f"△{speaker}快速翻开第{i+1}本受潮卷宗，把湿透的封皮平铺在灯箱玻璃上，指尖微颤。")
    for i in range(13):
        lines.append(f"{speaker}：这份火场记录被人改过日期。")
    return "\n".join(lines) + "\n"


def _make_valid_track_j_prompt(shot_body: str | None = None, refs: list[str] | None = None) -> str:
    refs = refs or ["档案馆_夜_Q_V01.png", "苏棠_常服全身.png"]
    body = shot_body or (
        "画左苏棠站在灯箱前，身体与右手镊子朝向画右两步外的程野；程野面向她，目光盯住底片。"
        "摄影机从苏棠身后偏画左、高1.5米起，65mm、f/2.8拍中近景，中速前移半步停住。"
        "苏棠说“有人改了时间”，只有她张口；程野沉默。窗外冷月斜照，台灯暖光补亮面颊。"
    )
    return (
        "# 01｜资产引用\n\n"
        "## 场景\n"
        f"档案馆修复室：@{refs[0]}\n\n"
        "## 人物\n"
        f"人物名称：苏棠，@{refs[1]}\n\n"
        "# 02｜视觉风格\n\n"
        "1. 视觉风格：现实悬疑电影质感。\n"
        "2. 拍摄设备：ARRI ALEXA mini 电影摄影成像质感目标。\n\n"
        "# 03｜禁止项\n\n"
        "（所有镜头中禁止出现文字字幕）\n\n"
        "# 04｜分镜\n\n"
        "视频时长：6.0秒\n\n"
        "## 0.0–3.0秒\n\n"
        f"{body}\n\n"
        "## 3.0–6.0秒\n\n"
        f"{body}\n"
    )


class TestG4V22(unittest.TestCase):
    def test_old_name_leak_triggers_blk10(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            canon = root / "06-Canon.md"
            canon.write_text(
                "| 角色 ID | 原著姓名 / 绰号 | 新定稿姓名 | 身份与阵营 | 禁用旧称谓列表（含别名/小名） | 生效版本 |\n"
                "| --- | --- | --- | --- | --- | --- |\n"
                "| CH-01 | 林婉清 | 苏棠 | 女主 | 婉清、林小姐 | Canon v1.0 |\n"
                "| 场景 | SC-01 | 档案馆修复室 |\n",
                encoding="utf-8",
            )
            script = root / "ep1_3.md"
            ep1 = _make_valid_episode(1, speaker="苏棠")
            ep2 = _make_valid_episode(2, speaker="苏棠").replace("被人改过日期", "被林婉清藏起来了", 1)
            ep3 = _make_valid_episode(3, speaker="苏棠")
            script.write_text("\n".join([ep1, ep2, ep3]), encoding="utf-8")

            res = g4.validate_batch(script_path=script, canon_path=canon)
            self.assertEqual(res["verdict"], "BLOCK")
            blk10 = [b for b in res["blocks"] if b["rule"] == "BLK-10"]
            self.assertEqual(len(blk10), 1)
            self.assertEqual(blk10[0]["ep"], 2)
            self.assertIn("林婉清", blk10[0]["detail"])

    def test_clean_names_pass_blk10(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            canon = root / "06-Canon.md"
            canon.write_text(
                "| 角色 ID | 原著姓名 / 绰号 | 新定稿姓名 | 身份与阵营 | 禁用旧称谓列表（含别名/小名） | 生效版本 |\n"
                "| --- | --- | --- | --- | --- | --- |\n"
                "| CH-01 | 林婉清 | 苏棠 | 女主 | 婉清、林小姐 | Canon v1.0 |\n"
                "| 场景 | SC-01 | 档案馆修复室 |\n",
                encoding="utf-8",
            )
            script = root / "ep1_3.md"
            script.write_text(
                "\n".join([_make_valid_episode(i) for i in (1, 2, 3)]),
                encoding="utf-8",
            )
            res = g4.validate_batch(script_path=script, canon_path=canon)
            blk10 = [b for b in res["blocks"] if b["rule"] == "BLK-10"]
            self.assertEqual(blk10, [])


class TestD3PackageValidator(unittest.TestCase):
    def test_track_j_pass(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            scene_dir = pathlib.Path(td) / "1-1"
            pack_dir = scene_dir / "镜头1-6秒"
            pack_dir.mkdir(parents=True)
            (pack_dir / "档案馆_夜_Q_V01.png").write_bytes(b"PNG")
            (pack_dir / "苏棠_常服全身.png").write_bytes(b"PNG")
            (pack_dir / "第1集_1-1_镜头1_视频生成提示词_V01.md").write_text(
                _make_valid_track_j_prompt(), encoding="utf-8"
            )
            res = d3.validate_d3(scene_dir, track="J", max_shot_duration=3.0)
            self.assertEqual(res["verdict"], "PASS", res)

    def test_track_j_blocks_shot_duration_exceeding_limit(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            pack_dir = pathlib.Path(td) / "镜头1-6秒"
            pack_dir.mkdir(parents=True)
            (pack_dir / "档案馆_夜_Q_V01.png").write_bytes(b"PNG")
            (pack_dir / "苏棠_常服全身.png").write_bytes(b"PNG")
            (pack_dir / "第1集_1-1_镜头1_视频生成提示词_V01.md").write_text(
                _make_valid_track_j_prompt(), encoding="utf-8"
            )
            res = d3.validate_d3(pack_dir, track="J", max_shot_duration=2.5)
            self.assertEqual(res["verdict"], "BLOCK")
            rules = {b["rule"] for b in res["blocks"]}
            self.assertIn("D3J-BLK-SHOTDUR", rules)

    def test_track_j_blocks_shot_over_500_and_missing_ref_and_ruler(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            pack_dir = pathlib.Path(td) / "镜头1-6秒"
            pack_dir.mkdir(parents=True)
            (pack_dir / "苏棠_带尺测量版.png").write_bytes(b"PNG")
            (pack_dir / "多余废图.png").write_bytes(b"PNG")
            long_shot = "画" * 505
            (pack_dir / "第1集_1-1_镜头1_视频生成提示词_V01.md").write_text(
                _make_valid_track_j_prompt(
                    shot_body=long_shot,
                    refs=["缺失场景图.png", "苏棠_带尺测量版.png"],
                ),
                encoding="utf-8",
            )
            res = d3.validate_d3(pack_dir, track="J")
            self.assertEqual(res["verdict"], "BLOCK")
            rules = {b["rule"] for b in res["blocks"]}
            self.assertIn("D3J-BLK-SHOT500", rules)
            self.assertIn("D3J-BLK-MISSING-REF", rules)
            self.assertIn("D3J-BLK-EXTRA-FILE", rules)
            self.assertIn("D3J-BLK-RULER", rules)

    def test_track_s_pass_and_limits(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            s_dir = pathlib.Path(td) / "轨道S"
            s_dir.mkdir(parents=True)
            for i in range(1, 11):
                (s_dir / f"img_{i}.png").write_bytes(b"PNG")

            ok_file = s_dir / "seg_01.md"
            ok_file.write_text(
                "时长：10秒\n引用：@img_1.png @img_2.png\n画左苏棠翻开卷宗，台灯暖光补面，段末停在底片特写。\n",
                encoding="utf-8",
            )
            res_ok = d3.validate_d3(s_dir, track="S")
            self.assertEqual(res_ok["verdict"], "PASS", res_ok)

            bad_file = s_dir / "seg_02.md"
            refs_10 = " ".join(f"@img_{i}.png" for i in range(1, 11))
            bad_file.write_text(
                f"时长：20秒\n引用：{refs_10}\nGate G4 残留词\n",
                encoding="utf-8",
            )
            res_bad = d3.validate_d3(s_dir, track="S")
            self.assertEqual(res_bad["verdict"], "BLOCK")
            rules = {b["rule"] for b in res_bad["blocks"]}
            self.assertIn("D3S-BLK-MAXIMG", rules)
            self.assertIn("D3S-BLK-DUR", rules)
            self.assertIn("D3-BLK-HYGIENE", rules)


if __name__ == "__main__":
    unittest.main(verbosity=2)
