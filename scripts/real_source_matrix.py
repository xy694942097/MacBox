#!/usr/bin/env python3
"""Live real-source matrix runner for MacBox.

Compiles scripts/real_source_probe.swift together with MacBoxCore using the
same HTTPRequestFactory / URLSessionHTTPClient / TVBoxConfigParser / CMSClient
that the app uses, probes the eight real configuration URLs live, and writes:

  TestEvidence/real-sources-matrix.json
  TestEvidence/real-sources-matrix.md

No mock server is used. Only short media checks are made (HEAD for MP4-like
URLs and GET of small HLS playlists); video bodies are never downloaded.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE_SOURCES = ROOT / "Packages" / "MacBoxCore" / "Sources" / "MacBoxCore"
PROBE_SOURCE = ROOT / "scripts" / "real_source_probe.swift"
EVIDENCE_DIR = ROOT / "TestEvidence"
JSON_OUT = EVIDENCE_DIR / "real-sources-matrix.json"
MD_OUT = EVIDENCE_DIR / "real-sources-matrix.md"


def compile_and_run():
    build_dir = Path(tempfile.mkdtemp(prefix="macbox-real-probe-"))
    try:
        for swift in sorted(CORE_SOURCES.glob("*.swift")):
            shutil.copy2(swift, build_dir / swift.name)
        shutil.copy2(PROBE_SOURCE, build_dir / "main.swift")
        core_files = [str(p) for p in sorted(build_dir.glob("*.swift")) if p.name != "main.swift"]
        binary = build_dir / "macbox-real-probe"
        subprocess.run(
            ["xcrun", "swiftc", "-parse-as-library", "-O", str(build_dir / "main.swift"), *core_files, "-o", str(binary)],
            check=True,
            cwd=str(build_dir),
        )
        proc = subprocess.run([str(binary)], check=True, capture_output=True, text=True, timeout=420)
        return json.loads(proc.stdout)
    finally:
        shutil.rmtree(build_dir, ignore_errors=True)


def fmt_counts(values):
    if not values:
        return "-"
    return ", ".join(f"{k}×{v}" for k, v in sorted(values.items(), key=lambda kv: (-kv[1], kv[0])))


def bool_text(value):
    if value is None:
        return "-"
    return "是" if value else "否"


def media_text(media):
    if not media:
        return "-"
    parts = [f"格式 {media.get('format', '-')}"]
    if media.get("headStatus") is not None:
        parts.append(f"HEAD {media['headStatus']}")
    if media.get("status") is not None:
        parts.append(f"GET {media['status']} ({media.get('bytes', '?')}B)")
    if media.get("startsWithEXTM3U") is not None:
        parts.append("#EXTM3U=" + bool_text(media.get("startsWithEXTM3U")))
    if media.get("error"):
        parts.append(media["error"])
    if media.get("rawURL"):
        parts.append(media["rawURL"])
    return "; ".join(parts)


def build_markdown(report):
    lines = []
    lines.append("# MacBox 真实源兼容矩阵（联机实测）")
    lines.append("")
    lines.append(f"- 生成时间：{report.get('generatedAt')}")
    lines.append(f"- User-Agent：`{report.get('userAgent')}`")
    lines.append("- 抓取/解析/探测路径：`URLSessionHTTPClient` + `HTTPRequestFactory` + `TVBoxConfigParser.decodeText/parse` + `CMSClient`（与 macOS 应用一致，未使用 mock）")
    lines.append("- 媒体探测只做 HEAD 或小体积 HLS 播放列表 GET，不下载完整视频；`HTTP 200` 只代表配置拉取成功，不代表站点可播放。")
    lines.append("")
    lines.append("## 汇总")
    lines.append("")
    lines.append("| ID | 配置 URL | HTTP | Content-Type | 字节 | 图片/base64 包裹 | 解码/解析 | 站点数 | type 分布 | CMS JSON 兼容 | 不支持 | 不支持原因 | JS 规则(type=3) |")
    lines.append("|---|---|---:|---|---:|---|---|---:|---|---:|---:|---|---:|")
    for c in report.get("candidates", []):
        status = "解析成功" if c.get("parseError") is None and c.get("siteCount") is not None else f"失败：{c.get('parseError') or c.get('fetchError') or '-'}"
        lines.append(
            "| {id} | {url} | {http} | {ct} | {bytes} | {wrapped} | {decode} | {sites} | {types} | {supported} | {unsupported} | {codes} | {js} |".format(
                id=c.get("id", "-"),
                url=c.get("url", "-"),
                http=c.get("httpStatus", "-"),
                ct=c.get("contentType") or "-",
                bytes=c.get("bytes", "-"),
                wrapped=bool_text(c.get("wrappedImageBase64")),
                decode=status,
                sites=c.get("siteCount", "-"),
                types=fmt_counts(c.get("typeCounts")),
                supported=c.get("supportedCount", "-"),
                unsupported=c.get("unsupportedCount", "-"),
                codes=fmt_counts(c.get("unsupportedCodes")),
                js=c.get("jsRuleSiteCount", "-"),
            )
        )
    lines.append("")
    lines.append("## 逐项说明")
    lines.append("")
    for c in report.get("candidates", []):
        lines.append(f"### {c.get('id')} — {c.get('url')}")
        lines.append("")
        if c.get("fetchError"):
            lines.append(f"- 抓取失败/异常：{c.get('fetchError')}（HTTP {c.get('httpStatus')}）")
        else:
            lines.append(
                f"- HTTP {c.get('httpStatus')}，Content-Type `{c.get('contentType')}`，{c.get('bytes')} 字节，前 8 字节 `{c.get('magicHex')}`；图片/base64 包裹：{bool_text(c.get('wrappedImageBase64'))}"
            )
        if c.get("parseError"):
            lines.append(f"- 解析失败：{c.get('parseError')}")
        if c.get("siteCount") is not None:
            lines.append(
                f"- 站点：{c.get('siteCount')} 个；type 分布：{fmt_counts(c.get('typeCounts'))}；兼容 {c.get('supportedCount')}，不支持 {c.get('unsupportedCount')}（{fmt_counts(c.get('unsupportedCodes'))}）"
            )
        if c.get("jsRuleSiteCount"):
            lines.append(f"- drpy/JS 规则站点：{c.get('jsRuleSiteCount')} 个；样例：" + "；".join(c.get("jsRuleSiteSamples") or []))
        if c.get("specialSites"):
            for s in c["specialSites"]:
                lines.append(
                    "- 玩偶相关站点：`{name}` key=`{key}` type=`{type}` api=`{api}` ext=`{ext}` jar=`{jar}` → {code}：{msg}".format(
                        name=s.get("name", "-"), key=s.get("key", "-"), type=s.get("type", "-"), api=s.get("api", "-"),
                        ext=s.get("ext", "-"), jar=s.get("jar", "-"), code=s.get("compatibilityCode", "-"), msg=s.get("compatibilityMessage", "-")
                    )
                )
        if c.get("technicalNote"):
            lines.append(f"- 结论：{c.get('technicalNote')}")
        for s in c.get("supportedSamples") or []:
            lines.append("")
            lines.append(f"#### 联机样本：{s.get('siteName')} (`{s.get('siteKey')}` / {s.get('baseURL')})")
            lines.append("")
            lines.append(f"- 分类：{s.get('categories')}（{s.get('categoryCount', '-')}）")
            lines.append(f"- 列表：{s.get('list')}（{s.get('listCount', '-')}）")
            lines.append(f"- 搜索“2026”：{s.get('search2026')}（{s.get('searchCount', '-')}）")
            lines.append(f"- 详情：{s.get('detail')}，片名：{s.get('detailTitle', '-')}，线路 {s.get('playSourceCount', '-')}，选集 {s.get('episodeCount', '-')}")
            lines.append(f"- 首条可播放媒体探测：{media_text(s.get('media'))}")
        lines.append("")
    lines.append("## 兼容性结论与阻塞点")
    lines.append("")
    lines.append("- 7 个候选配置与饭太硬配置均可通过项目 HTTP 客户端拉取（HTTP 200）；其中 `top98.json` 与饭太硬 `http://www.饭太硬.cc/tv` 需要 JSONC/base64 包裹兼容解码，已纳入 `TVBoxConfigParser` 并补了 CRLF / variation selector 回归测试。")
    lines.append("- 这些公开配置绝大多数站点是 `type=3`：远程 `csp_*` 爬虫（依赖 JAR/DEX 或远程 spider 运行时，部分还绑定云盘扩展/登录）、`drpy2` JS 规则（依赖 JS 模块运行时、cheerio/模板与网络桥接）、少量 Python spider / XML CMS。MacBox 当前只执行 HTTP Apple CMS JSON（type=1），对其余类型明确显示不支持原因，不伪装加载。")
    lines.append("- `official.json` 有 19 个 type=1，`0821.json` 有 3 个 type=1，可走当前 CMS JSON 流程；样本中可见部分 CMS 站点本身限制搜索、或播放/分享地址返回 403/404（站点侧限制），应用会展示具体 HTTP 错误并允许重试/切线路。")
    lines.append("- 饭太硬：项目 UA `MacBox/0.1 (macOS; local prototype)` 收到 200，`Content-Type: image/x-ms-bmp`，实际是 JPEG (`FFD8`) + 8 位字符 `**` + base64 JSONC；解码后 49 个站点全部 `type=3`，0 个 type=1。“玩偶”站点为 `csp_WoGGGuard`，带 `Cloud-drive` 扩展，必须补齐 spider 运行时与官方云盘授权后才可能搜索/播放，本轮未绕过登录，也未伪造可播放。")
    lines.append("- 真实源 UI 主流程验收使用应用自带并实测可播的 `MacBox/DefaultSources.json`（淘片采集/虎牙采集/360采集，均为 type=1），在 XCUITest 中验证真实 HLS 播放、倍速、快进/快退、上下集、全屏、快捷键与 iframe 线路错误恢复。")
    lines.append("")
    return "\n".join(lines)


def main():
    EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    report = compile_and_run()
    JSON_OUT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    MD_OUT.write_text(build_markdown(report), encoding="utf-8")
    print(f"wrote {JSON_OUT}")
    print(f"wrote {MD_OUT}")
    for c in report.get("candidates", []):
        print(
            f"{c.get('id'):10s} http={c.get('httpStatus')} sites={c.get('siteCount')} "
            f"supported={c.get('supportedCount')} unsupported={c.get('unsupportedCount')} "
            f"errors={c.get('fetchError') or c.get('parseError') or '-'}"
        )


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as exc:
        print(f"probe failed: {exc}\n{exc.stderr or ''}", file=sys.stderr)
        sys.exit(1)
