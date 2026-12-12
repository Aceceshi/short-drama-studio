#!/usr/bin/env python3
"""
D1/D2 Delivery Package Purifier & Anti-AI-Cliche / Pacing Checker
for Short Drama Workflow v2.1 (read-only).
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys

REQUIRED_FILES = [
    "01-故事梗概与亮点.md",
    "02-人物小传与全剧大纲.md",
    "03-分集梗概.md",
    "04-剧本正文全本.md",
    "05-创作与合规说明.md",
]

FORBIDDEN_PATTERNS = [
    r"Gate",
    r"Canon",
    r"Recycle",
    r"Context\s*Pack",
    r"(?i:\bTODO\b)",
    r"(?i:\bTBD\b)",
    r"待定",
    r"待填",
    r"待补",
    r"B0[1-9]",
    r"\bP0A?\b",
    r"\bP[1-3]\b",
    r"\bF0[1-9]\b",
    r"\bSC0[1-9]\b",
    r"\bPR0[1-9]\b",
    r"\bS0[1-9]\b",
    r"\bQ0[1-9]\b",
    r"\bOS[：:]",
    r"\bVO[：:]",
]

AI_CLICHES = [
    "嘴角勾起一抹",
    "眼中闪过一丝",
    "瞳孔骤缩",
    "气氛瞬间凝固",
    "空气仿佛凝固",
    "不由自主",
    "深吸一口气",
    "不可置信",
    "仿佛时间静止",
    "内心掀起了惊涛骇浪",
]

HAN_RE = re.compile(r"[\u4e00-\u9fff]")
EP_SPLIT_RE = re.compile(r"(?=^#{0,3}\s*第\s*\d+\s*集\b)", re.M)
DLG_LINE_RE = re.compile(
    r"^([^△\n：:（(]+?)(?:os|vo|OS|VO)?(?:[（(][^）)]+[）)])?[：:](.*)$"
)


def check_delivery(delivery_dir: pathlib.Path) -> dict:
    missing = [f for f in REQUIRED_FILES if not (delivery_dir / f).exists()]
    pat = re.compile("|".join(FORBIDDEN_PATTERNS))
    file_reports = []
    total_forbidden = 0

    for fname in REQUIRED_FILES:
        p = delivery_dir / fname
        if not p.exists():
            continue
        txt = p.read_text(encoding="utf-8")
        hits = pat.findall(txt)
        total_forbidden += len(hits)
        file_reports.append(
            {
                "file": fname,
                "bytes": p.stat().st_size,
                "forbidden_hits": len(hits),
                "hits_sample": hits[:10],
            }
        )

    cliche_hits: dict[str, int] = {}
    max_speed_60 = 0.0
    ep_count = 0
    script_file = delivery_dir / "04-剧本正文全本.md"
    if script_file.exists():
        raw = script_file.read_text(encoding="utf-8")
        eps = [e.strip() for e in EP_SPLIT_RE.split(raw) if re.match(r"^#{0,3}\s*第\s*\d+\s*集", e.strip())]
        ep_count = len(eps)
        for ep in eps:
            for c in AI_CLICHES:
                cnt = ep.count(c)
                if cnt:
                    cliche_hits[c] = cliche_hits.get(c, 0) + cnt
            dlg_han = 0
            for line in ep.splitlines():
                s = line.strip()
                if s.startswith("△") or s.startswith("人物") or re.match(r"^\d+-\d+\s+", s):
                    continue
                m = DLG_LINE_RE.match(s)
                if m:
                    dlg_han += len(HAN_RE.findall(m.group(2)))
            max_speed_60 = max(max_speed_60, dlg_han / 60.0)

    status = "PASS"
    if missing or total_forbidden > 0 or max_speed_60 > 6.0:
        status = "FAIL"

    return {
        "delivery_dir": str(delivery_dir),
        "status": status,
        "missing_files": missing,
        "total_forbidden_hits": total_forbidden,
        "files": file_reports,
        "script_episodes": ep_count,
        "max_dialogue_speed_60s": round(max_speed_60, 2),
        "ai_cliche_hits": cliche_hits,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="D2 Delivery Package Purifier Check")
    ap.add_argument("delivery_dir", type=pathlib.Path, help="Path to 07-交付包 directory")
    ap.add_argument("--json", action="store_true", help="Output raw JSON")
    args = ap.parse_args()

    res = check_delivery(args.delivery_dir)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print(f"Status: {res['status']}")
        print(f"Missing files: {res['missing_files']}")
        print(f"Total forbidden hits: {res['total_forbidden_hits']}")
        for fr in res["files"]:
            print(
                f"  - {fr['file']} ({fr['bytes']} bytes): forbidden={fr['forbidden_hits']} {fr['hits_sample']}"
            )
        print(
            f"Script episodes: {res['script_episodes']} | Max dialogue speed @60s: {res['max_dialogue_speed_60s']} 汉字/秒"
        )
        print(f"AI cliche hits: {res['ai_cliche_hits']}")
    return 0 if res["status"] == "PASS" else 2


if __name__ == "__main__":
    sys.exit(main())
