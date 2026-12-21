#!/usr/bin/env python3
"""Local mock Apple CMS / TVBox configuration / media server for MacBox.

Only synthetic, original fixture content is served. It depends solely on the
Python standard library (Python 3.9+), binds to 127.0.0.1, and is intended for
automated tests and offline manual verification of the MacBox prototype.
"""
from __future__ import annotations

import argparse
import json
import math
import re
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent
FIXTURES = ROOT / "fixtures"
POSTERS = FIXTURES / "posters"
MEDIA = ROOT / "media"

PAGE_LIMIT = 4
CATEGORIES = [
    {"type_id": "0", "type_name": "全部"},
    {"type_id": "1", "type_name": "电影"},
    {"type_id": "2", "type_name": "剧集"},
    {"type_id": "3", "type_name": "纪录片"},
    {"type_id": "4", "type_name": "动画"},
]

_CONTENT_TYPE_BY_SUFFIX = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".mov": "video/quicktime",
    ".m3u8": "application/vnd.apple.mpegurl",
    ".ts": "video/mp2t",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".flv": "video/x-flv",
    ".json": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".html": "text/html; charset=utf-8",
}


def build_videos(base: str) -> list[dict]:
    """Original mock catalogue. URLs point at media served by this process."""
    media = base + "/media"
    posters = base + "/posters"
    return [
        {
            "vod_id": 101,
            "vod_name": "星海航线",
            "poster": "poster_101.png",
            "vod_remarks": "全2集",
            "vod_year": "2026",
            "type_id": "1",
            "type_name": "电影",
            "vod_director": "林澜",
            "vod_actor": "周屿, 沈星河, 白露",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "8.6",
            "vod_time": "2026-12-21 10:00:00",
            "vod_content": "<p>一艘执行测绘任务的实验飞船，在熟悉的海域发现了一条从未标注的航线。</p><p>船员们必须在地图失效前，决定返航还是继续向前。&nbsp;本片为 MacBox 本地 mock 测试内容。</p>",
            "sources": [
                ("本地 MP4", [
                    ("第1集", f"{media}/star_route_e1.mp4"),
                    ("第2集", f"{media}/star_route_e2.mp4"),
                ]),
                ("HLS 流", [
                    ("第1集", f"{media}/star_route_hls/index.m3u8"),
                    ("第2集", f"{media}/star_route_hls_ep2/index.m3u8"),
                ]),
                ("特殊格式演示", [
                    ("预告（FLV 不支持）", f"{media}/trailer.flv"),
                    ("失效地址（404）", f"{media}/missing.mp4"),
                    ("磁力链接（不支持协议）", "magnet:?xt=urn:btih:macboxmock"),
                ]),
            ],
        },
        {
            "vod_id": 102,
            "vod_name": "山谷里的信号",
            "poster": "poster_102.png",
            "vod_remarks": "HD",
            "vod_year": "2025",
            "type_id": "1",
            "type_name": "电影",
            "vod_director": "苏禾",
            "vod_actor": "陈野, 方宁",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "8.1",
            "vod_time": "2026-12-20 18:20:00",
            "vod_content": "<p>山谷中的旧中继站重新收到一段规律信号，两名维修员沿着电缆寻找来源。</p><p>这是用于验证影视列表、搜索和 MP4 播放的原创 mock 影片。</p>",
            "sources": [
                ("本地 MP4", [("正片", f"{media}/valley_signal.mp4")]),
                ("HLS 流", [("正片", f"{media}/star_route_hls/index.m3u8")]),
            ],
        },
        {
            "vod_id": 103,
            "vod_name": "最后一班电车",
            "poster": "poster_103.png",
            "vod_remarks": "更新至 第2集",
            "vod_year": "2026",
            "type_id": "2",
            "type_name": "剧集",
            "vod_director": "顾川",
            "vod_actor": "许棠, 宋一",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "7.9",
            "vod_time": "2026-12-19 22:05:00",
            "vod_content": "<p>末班电车每天多停靠一站，而那一站不在任何线路图上。</p><p>两集原创短剧，用于测试多集选集与切换播放。</p>",
            "sources": [
                ("本地 MP4", [
                    ("第1集", f"{media}/star_route_e1.mp4"),
                    ("第2集", f"{media}/star_route_e2.mp4"),
                ]),
                ("HLS 流", [
                    ("第1集", f"{media}/star_route_hls/index.m3u8"),
                    ("第2集", f"{media}/star_route_hls_ep2/index.m3u8"),
                ]),
            ],
        },
        {
            "vod_id": 104,
            "vod_name": "纸飞机的夏天",
            "poster": "poster_104.png",
            "vod_remarks": "全1集",
            "vod_year": "2024",
            "type_id": "4",
            "type_name": "动画",
            "vod_director": "叶青",
            "vod_actor": "小满, 阿远",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "8.4",
            "vod_time": "2026-12-18 09:30:00",
            "vod_content": "<p>屋顶上的纸飞机飞过整座小镇，带回一封写给夏天的回信。</p>",
            "sources": [
                ("本地 MP4", [("正片", f"{media}/star_route_e2.mp4")]),
            ],
        },
        {
            "vod_id": 105,
            "vod_name": "海岸线日记",
            "poster": "poster_105.png",
            "vod_remarks": "全2集",
            "vod_year": "2025",
            "type_id": "3",
            "type_name": "纪录片",
            "vod_director": "程远",
            "vod_actor": "旁白：江声",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "8.8",
            "vod_time": "2026-12-17 12:10:00",
            "vod_content": "<p>沿着海岸线记录潮汐、灯塔与渔港的四季变化。</p><p>用于验证 HLS 流与多线路切换。</p>",
            "sources": [
                ("HLS 流", [
                    ("第1集", f"{media}/star_route_hls/index.m3u8"),
                    ("第2集", f"{media}/star_route_hls_ep2/index.m3u8"),
                ]),
                ("本地 MP4", [("第1集", f"{media}/star_route_e1.mp4")]),
            ],
        },
        {
            "vod_id": 106,
            "vod_name": "雾中灯塔",
            "poster": "poster_106.png",
            "vod_remarks": "HD",
            "vod_year": "2023",
            "type_id": "1",
            "type_name": "电影",
            "vod_director": "沈默",
            "vod_actor": "陆遥, 顾北",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "7.6",
            "vod_time": "2026-12-16 20:00:00",
            "vod_content": "<p>大雾封锁港口的一夜，守塔人必须让最后一艘船找到航道。</p>",
            "sources": [
                ("本地 MP4", [("正片", f"{media}/star_route_e1.mp4")]),
            ],
        },
        {
            "vod_id": 107,
            "vod_name": "夜行列车",
            "poster": "poster_107.png",
            "vod_remarks": "全2集",
            "vod_year": "2024",
            "type_id": "2",
            "type_name": "剧集",
            "vod_director": "贺安",
            "vod_actor": "林夏, 纪川",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "7.8",
            "vod_time": "2026-12-15 23:40:00",
            "vod_content": "<p>列车穿过夜色，每节车厢都藏着一位乘客未说出口的目的地。</p>",
            "sources": [
                ("HLS 流", [
                    ("第1集", f"{media}/star_route_hls/index.m3u8"),
                    ("第2集", f"{media}/star_route_hls_ep2/index.m3u8"),
                ]),
            ],
        },
        {
            "vod_id": 108,
            "vod_name": "微光实验室",
            "poster": "poster_108.png",
            "vod_remarks": "更新中",
            "vod_year": "2026",
            "type_id": "3",
            "type_name": "纪录片",
            "vod_director": "唐微",
            "vod_actor": "实验员群像",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "8.2",
            "vod_time": "2026-12-14 16:00:00",
            "vod_content": "<p>记录一间小实验室如何用微弱的灯光完成一次次耐心试验。</p>",
            "sources": [
                ("本地 MP4", [("正片", f"{media}/star_route_e2.mp4")]),
            ],
        },
        {
            "vod_id": 109,
            "vod_name": "风筝与海",
            "poster": "poster_109.png",
            "vod_remarks": "HD",
            "vod_year": "2025",
            "type_id": "4",
            "type_name": "动画",
            "vod_director": "闻溪",
            "vod_actor": "阿岚, 小舟",
            "vod_area": "本地",
            "vod_lang": "中文",
            "vod_score": "8.0",
            "vod_time": "2026-12-13 11:15:00",
            "vod_content": "<p>一只风筝越过海面，把两个孩子的约定带向远方。</p>",
            "sources": [
                ("本地 MP4", [("正片", f"{media}/star_route_e1.mp4")]),
            ],
        },
    ]


def highlight(name: str, keyword: str) -> str:
    if not keyword:
        return name
    index = name.lower().find(keyword.lower())
    if index < 0:
        return name
    end = index + len(keyword)
    return name[:index] + '<font color="#F5A623">' + name[index:end] + "</font>" + name[end:]


def join_play_sources(sources: list[tuple[str, list[tuple[str, str]]]]) -> tuple[str, str]:
    play_from = "$$$".join(name for name, _ in sources)
    groups = []
    for _, episodes in sources:
        groups.append("#".join(f"{title}${url}" for title, url in episodes))
    return play_from, "$$$".join(groups)


def summary_payload(video: dict, base: str, keyword: str = "") -> dict:
    return {
        "vod_id": video["vod_id"],
        "vod_name": highlight(video["vod_name"], keyword),
        "vod_pic": f"{base}/posters/{video['poster']}",
        "vod_remarks": video["vod_remarks"],
        "vod_year": video["vod_year"],
        "type_id": video["type_id"],
        "type_name": video["type_name"],
    }


def detail_payload(video: dict, base: str) -> dict:
    payload = summary_payload(video, base)
    play_from, play_url = join_play_sources(video["sources"])
    payload.update({
        "vod_director": video["vod_director"],
        "vod_actor": video["vod_actor"],
        "vod_area": video["vod_area"],
        "vod_lang": video["vod_lang"],
        "vod_score": video["vod_score"],
        "vod_time": video["vod_time"],
        "vod_content": video["vod_content"],
        "vod_play_from": play_from,
        "vod_play_url": play_url,
    })
    return payload


def paginate(items: list, page: int, limit: int) -> tuple[list, int, int]:
    total = len(items)
    page = max(1, page)
    page_count = max(1, int(math.ceil(total / float(limit)))) if total else 1
    start = (page - 1) * limit
    return items[start:start + limit], page, page_count


def build_config(base: str) -> dict:
    return {
        "name": "MacBox 本地测试配置",
        "author": "MacBox MockServer",
        "sites": [
            {
                "key": "mock_cms",
                "name": "本地测试影视（CMS JSON）",
                "type": 1,
                "api": base + "/cms/api.php/provide/vod/",
                "searchable": 1,
                "quickSearch": 1,
                "filterable": 1,
            },
            {
                "key": "mock_cms_variant",
                "name": "变体接口站点",
                "type": "1",
                "api": base + "/cms-variant/api.php/provide/vod/?ac=list&token=demo",
                "searchable": 1,
            },
            {
                "key": "broken_http",
                "name": "错误演示站（HTTP 500）",
                "type": 1,
                "api": base + "/broken/api.php/provide/vod/",
                "searchable": 1,
            },
            {
                "key": "broken_format",
                "name": "格式错误演示站（HTML）",
                "type": 1,
                "api": base + "/html/api.php/provide/vod/",
                "searchable": 1,
            },
            {
                "key": "csp_demo",
                "name": "示例 csp 爬虫站",
                "type": 3,
                "api": "csp_Demo",
                "searchable": 1,
            },
            {
                "key": "jar_demo",
                "name": "示例 JAR 扩展站",
                "type": 3,
                "api": base + "/spider.jar",
                "searchable": 1,
            },
            {
                "key": "py_demo",
                "name": "示例 Python 爬虫站",
                "type": 3,
                "api": base + "/spider.py",
                "searchable": 1,
            },
            {
                "key": "xml_demo",
                "name": "示例 XML 接口站",
                "type": 0,
                "api": base + "/cms/api.php/provide/vod/at/xml/",
                "searchable": 1,
            },
            {
                "key": "special_demo",
                "name": "示例特殊解析站",
                "type": 4,
                "api": base + "/special/",
                "searchable": 1,
            },
        ],
    }


class MockServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, handler):
        super().__init__(server_address, handler)
        self.base_url = f"http://127.0.0.1:{self.server_address[1]}"
        self.videos = build_videos(self.base_url)
        self.videos_by_id = {str(v["vod_id"]): v for v in self.videos}
        self.log_lock = threading.Lock()
        self.log_file = None


class Handler(BaseHTTPRequestHandler):
    server: MockServer
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # silence default stderr logging
        return

    # ---- logging ----
    def write_log(self, line: str) -> None:
        stamp = time.strftime("%Y-%m-%d %H:%M:%S")
        text = f"[{stamp}] {line}\n"
        with self.server.log_lock:
            try:
                sys.stderr.write(text)
                sys.stderr.flush()
            except Exception:
                pass
            if self.server.log_file:
                try:
                    with open(self.server.log_file, "a", encoding="utf-8") as handle:
                        handle.write(text)
                except Exception:
                    pass

    # ---- response helpers ----
    def send_bytes(self, status: int, body: bytes, content_type: str, extra_headers: dict | None = None, head_only: bool = False) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, value)
        self.end_headers()
        if not head_only and body:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def send_json(self, status: int, payload: dict, head_only: bool = False) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_bytes(status, body, "application/json; charset=utf-8", head_only=head_only)

    def send_text(self, status: int, text: str, content_type: str = "text/plain; charset=utf-8", head_only: bool = False) -> None:
        self.send_bytes(status, text.encode("utf-8"), content_type, head_only=head_only)

    def send_file_with_range(self, file_path: Path, head_only: bool = False) -> None:
        if not file_path.is_file():
            self.send_text(404, "Not Found")
            return
        size = file_path.stat().st_size
        content_type = _CONTENT_TYPE_BY_SUFFIX.get(file_path.suffix.lower(), "application/octet-stream")
        if content_type == "application/vnd.apple.mpegurl":
            content_type = "application/vnd.apple.mpegurl; charset=utf-8"
        range_header = self.headers.get("Range")
        start, end = 0, max(size - 1, 0)
        status = 200
        extra = {"Accept-Ranges": "bytes"}
        if range_header and size > 0:
            match = re.match(r"bytes=(\d*)-(\d*)$", range_header.strip())
            if match and (match.group(1) or match.group(2)):
                if match.group(1):
                    start = int(match.group(1))
                    end = int(match.group(2)) if match.group(2) else size - 1
                else:
                    length = int(match.group(2))
                    start = max(0, size - length)
                    end = size - 1
                end = min(end, size - 1)
                if start > end or start >= size:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = 206
                extra["Content-Range"] = f"bytes {start}-{end}/{size}"
        length = 0 if size == 0 else (end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store")
        for key, value in extra.items():
            self.send_header(key, value)
        self.end_headers()
        if head_only or length == 0:
            return
        try:
            with open(file_path, "rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(64 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # ---- routing ----
    def do_HEAD(self):
        self.route(head_only=True)

    def do_GET(self):
        self.route(head_only=False)

    def route(self, head_only: bool = False) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        query = parse_qs(parsed.query, keep_blank_values=True)
        self.write_log(f"{'HEAD' if head_only else 'GET'} {self.path}")

        if path == "/health":
            self.send_json(200, {"ok": True, "base": self.server.base_url}, head_only=head_only)
            return
        if path in ("/config/tvbox.json", "/config/config.json"):
            self.send_json(200, build_config(self.server.base_url), head_only=head_only)
            return
        if path == "/config/invalid.json":
            self.send_text(200, "{ this is not valid json", "application/json; charset=utf-8", head_only=head_only)
            return
        if path.startswith("/posters/"):
            self.serve_static(POSTERS, path[len("/posters/"):], head_only)
            return
        if path.startswith("/media/"):
            self.serve_static(MEDIA, path[len("/media/"):], head_only)
            return
        if path.startswith("/cms-variant/api.php/provide/vod"):
            self.handle_variant_cms(query, head_only)
            return
        if path.startswith("/cms/api.php/provide/vod"):
            self.handle_standard_cms(query, head_only)
            return
        if path.startswith("/broken/"):
            self.send_text(500, "Mock CMS internal error", head_only=head_only)
            return
        if path.startswith("/html/"):
            self.send_text(200, "<!DOCTYPE html><html><head><title>Blocked</title></head><body>Mock anti-bot HTML page</body></html>", "text/html; charset=utf-8", head_only=head_only)
            return
        if path.startswith("/special/") or path.endswith(".jar") or path.endswith(".py"):
            self.send_text(404, "Not Found", head_only=head_only)
            return
        self.send_text(404, "Not Found", head_only=head_only)

    def serve_static(self, base_dir: Path, relative: str, head_only: bool) -> None:
        try:
            candidate = (base_dir / relative).resolve()
            base_resolved = base_dir.resolve()
            if base_resolved != candidate and base_resolved not in candidate.parents:
                self.send_text(403, "Forbidden")
                return
        except Exception:
            self.send_text(400, "Bad Request")
            return
        self.send_file_with_range(candidate, head_only=head_only)

    def selected_videos(self, query: dict) -> tuple[list[dict], str, int, str]:
        type_id = (query.get("t") or [""])[0].strip()
        keyword = (query.get("wd") or [""])[0].strip()
        page_raw = (query.get("pg") or ["1"])[0]
        try:
            page = max(1, int(page_raw))
        except ValueError:
            page = 1
        items = list(self.server.videos)
        if type_id and type_id not in ("0", "all"):
            items = [v for v in items if v["type_id"] == type_id]
        if keyword:
            needle = keyword.lower()
            items = [v for v in items if needle in v["vod_name"].lower()]
        return items, keyword, page, type_id

    def handle_standard_cms(self, query: dict, head_only: bool) -> None:
        base = self.server.base_url
        ac = (query.get("ac") or [""])[0]
        ids = (query.get("ids") or [""])[0].strip()
        if ac == "detail" or (ac == "videolist" and ids):
            video = self.server.videos_by_id.get(ids)
            items = [detail_payload(video, base)] if video else []
            self.send_json(200, {
                "code": 1,
                "msg": "数据列表",
                "page": 1,
                "pagecount": 1,
                "limit": 20,
                "total": len(items),
                "list": items,
            }, head_only=head_only)
            return

        items, keyword, page, _ = self.selected_videos(query)
        page_items, page, page_count = paginate(items, page, PAGE_LIMIT)
        payload = {
            "code": 1,
            "msg": "数据列表",
            "page": page,
            "pagecount": page_count,
            "limit": str(PAGE_LIMIT),
            "total": len(items),
            "class": CATEGORIES,
            "list": [summary_payload(video, base, keyword if ac != "list" or keyword else "") for video in page_items],
        }
        self.send_json(200, payload, head_only=head_only)

    def handle_variant_cms(self, query: dict, head_only: bool) -> None:
        base = self.server.base_url
        ac = (query.get("ac") or [""])[0]
        ids = (query.get("ids") or [""])[0].strip()
        if ac == "detail":
            self.send_json(200, {"code": 0, "msg": "ac=detail 未启用，请改用 ac=videolist&ids="}, head_only=head_only)
            return

        if ids:
            if ids != "201":
                self.send_json(200, {"status": "ok", "data": {"list": []}}, head_only=head_only)
                return
            self.send_json(200, {
                "status": "ok",
                "data": {
                    "list": [{
                        "id": 201,
                        "title": "变体接口短片",
                        "cover": f"{base}/posters/poster_201.png",
                        "note": "全1集",
                        "year": 2026,
                        "typeName": "短片",
                        "type_id": 1,
                        "content": "该站点使用 data 包装、camelCase 字段和 legacy 详情接口，用于验证兼容层。",
                        "play_from": "MP4 线路",
                        "play_url": f"正片${base}/media/star_route_e1.mp4",
                    }]
                },
            }, head_only=head_only)
            return

        keyword = (query.get("wd") or [""])[0].strip()
        page_raw = (query.get("pg") or ["1"])[0]
        try:
            page = max(1, int(page_raw))
        except ValueError:
            page = 1
        videos = [
            {"id": "201", "title": "变体接口短片", "poster": "poster_201.png", "note": "全1集", "year": "2026", "typeName": "短片"},
            {"id": "202", "title": "变体接口预告", "poster": "poster_101.png", "note": "HD", "year": "2026", "typeName": "短片"},
        ]
        if keyword:
            videos = [v for v in videos if keyword.lower() in v["title"].lower()]
        page_items, page, page_count = paginate(videos, page, PAGE_LIMIT)
        self.send_json(200, {
            "status": "ok",
            "data": {
                "page": str(page),
                "pagecount": str(page_count),
                "total": str(len(videos)),
                "classes": [
                    {"typeId": "1", "typeName": "短片"},
                ],
                "list": [{
                    "id": int(v["id"]),
                    "title": highlight(v["title"], keyword),
                    "cover": f"{base}/posters/{v['poster']}",
                    "note": v["note"],
                    "year": int(v["year"]),
                    "type_id": "1",
                    "typeName": v["typeName"],
                } for v in page_items],
            },
        }, head_only=head_only)


def choose_port(host: str) -> int:
    # port 0 lets the OS pick a free port.
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="MacBox local mock server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765, help="0 picks a free port")
    parser.add_argument("--port-file", default="", help="write the bound port to this file")
    parser.add_argument("--config-out", default="", help="write the mock TVBox config JSON to this file")
    parser.add_argument("--log-file", default="", help="append request logs to this file")
    args = parser.parse_args()

    server = MockServer((args.host, args.port), Handler)
    if args.log_file:
        Path(args.log_file).write_text("", encoding="utf-8")
        server.log_file = args.log_file
    bound_port = server.server_address[1]
    if args.port_file:
        Path(args.port_file).write_text(str(bound_port), encoding="utf-8")
    if args.config_out:
        Path(args.config_out).write_text(
            json.dumps(build_config(server.base_url), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    print(f"MacBox mock server listening on {server.base_url}", flush=True)
    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
