"""Summarize the JUnit reports and execution results of one E2E run."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree


@dataclass
class Counts:
    tests: int = 0
    failures: int = 0
    errors: int = 0
    skipped: int = 0

    def add(self, other):
        self.tests += other.tests
        self.failures += other.failures
        self.errors += other.errors
        self.skipped += other.skipped


def read_counts(element):
    """Count testcase records once, verifying aggregate counters when supplied."""
    counts = Counts()
    for child in element:
        if child.tag == "testsuite":
            counts.add(read_counts(child))
        elif child.tag == "testcase" and element.tag == "testsuite":
            outcomes = {item.tag for item in child} & {"failure", "error", "skipped"}
            if len(outcomes) > 1:
                raise ValueError("contradictory testcase status")
            counts.tests += 1
            counts.failures += "failure" in outcomes
            counts.errors += "error" in outcomes
            counts.skipped += "skipped" in outcomes
        elif child.tag in {"testcase", "failure", "error", "skipped"}:
            raise ValueError("unexpected JUnit record")
    for key in ("tests", "failures", "errors", "skipped"):
        if key in element.attrib:
            if int(element.attrib[key]) != getattr(counts, key):
                raise ValueError("inconsistent JUnit counter")
    return counts


@dataclass
class Layer:
    status: str
    reason: str
    counts: Counts | None = None


def evaluate(report, job_status):
    counts = None
    reported_failure = False
    try:
        root = ElementTree.parse(report).getroot()
        if root.tag not in {"testsuite", "testsuites"}:
            raise ValueError("unsupported JUnit root")
        # A reported failure must remain a failure even if another counter is inconsistent.
        reported_failure = any(
            element.tag in {"failure", "error"} or (
                element.tag in {"testsuite", "testsuites"} and any(
                    element.attrib.get(key, "").isdigit() and int(element.attrib[key]) > 0
                    for key in ("failures", "errors")
                )
            )
            for element in root.iter()
        )
        counts = read_counts(root)
        reason = ""
    except FileNotFoundError:
        reason = "缺少本次报告"
    except (ElementTree.ParseError, OSError, ValueError):
        reason = "报告损坏、不可读或统计不一致"

    if job_status == "failure":
        return Layer("failed", "作业失败" + ("；" + reason if reason else ""), counts)
    if reported_failure:
        return Layer("failed", "报告存在失败或错误" + ("；" + reason if reason else ""), counts)
    if job_status != "success":
        reasons = {
            "cancelled": "作业取消",
            "skipped": "作业未执行",
            "unknown": "作业执行状态未知",
        }
        return Layer("unverified", reasons[job_status] + ("；" + reason if reason else ""), counts)
    if reason:
        return Layer("unverified", reason)
    if counts.tests == 0:
        return Layer("unverified", "零用例", counts)
    if counts.tests == counts.skipped:
        return Layer("unverified", "所有用例跳过", counts)
    if counts.skipped:
        return Layer("partial", "已执行用例通过，跳过项未验证", counts)
    return Layer("passed", "全部用例通过", counts)


def write_summary(output, layers):
    lines = [
        "# E2E 全量测试报告",
        "",
        f"生成时间（UTC）：{datetime.now(timezone.utc).isoformat(timespec='seconds')}",
        "",
        "## 汇总",
        "",
        "| 层级 | 用例数 | 执行数 | 失败 | 错误 | 跳过 | 本次结果 |",
        "|------|--------|--------|------|------|------|----------|",
    ]
    for name, layer in layers:
        if layer.counts is None:
            numbers = ["—"] * 5
        else:
            counts = layer.counts
            numbers = [counts.tests, counts.tests - counts.skipped,
                       counts.failures, counts.errors, counts.skipped]
        lines.append("| " + " | ".join(map(str, [name, *numbers, layer.reason])) + " |")

    failed = [name for name, layer in layers if layer.status == "failed"]
    unverified = [name for name, layer in layers if layer.status == "unverified"]
    partial = [name for name, layer in layers if layer.status == "partial"]

    lines.extend(["", "## 结论", ""])
    if failed:
        lines.append(f"❌ 测试失败：{'、'.join(failed)}。")
    if unverified:
        lines.append(f"⚠️ 未验证：{'、'.join(unverified)}。")
    if partial:
        lines.append(f"⚠️ 已执行用例通过，跳过项未验证：{'、'.join(partial)}。")
    if not (failed or unverified or partial):
        lines.append("✅ 层A 与 层B 全部通过。")
    lines.extend([
        "",
        "本报告仅记录本次自动化执行结果，失败详情请在原始测试产物中按权限查看，业务验收需另行确认。",
    ])

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("E2E summary generated.")
    return 1 if failed or unverified else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("a", "b"):
        parser.add_argument(f"--layer-{name}-report", required=True, type=Path)
        parser.add_argument(
            f"--layer-{name}-status", required=True,
            choices=("success", "failure", "cancelled", "skipped", "unknown"),
        )
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    layers = [
        ("层A API", evaluate(args.layer_a_report, args.layer_a_status)),
        ("层B UI", evaluate(args.layer_b_report, args.layer_b_status)),
    ]
    return write_summary(args.output, layers)


if __name__ == "__main__":
    raise SystemExit(main())
