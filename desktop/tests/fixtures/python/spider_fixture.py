"""Sanitized Python Spider fixture for MacBox tests.

The ``ext`` string passed to ``init()`` selects the behaviour, so one file
covers the normal protocol chain, the host network bridge and every denial
path. All URLs point at example.com and no real source data is included.
"""
import json

import requests
from base.spider import Spider
from bs4 import BeautifulSoup
from Crypto.Cipher import AES
from Crypto.Util.Padding import unpad
from lxml import etree
from pyquery import PyQuery

HOME_HTML = (
    '<html><body><ul class="list">'
    '<li class="item odd"><a href="/movie">电影</a>'
    '<li class="item"><a href="/tv">电视剧</a>'
    '</ul></body></html>'
)


PYQUERY_HTML = (
    '<div id="wrap" data-role="box">'
    '<ul class="list">'
    '<li class="item odd" data-id="1"><a href="/movie">电影</a><span>9.1</span>tail</li>'
    '<li class="item" data-id="2"><a href="/tv">电视剧</a><span>8.2</span></li>'
    '<li class="item last" data-id="3"><a href="/anime">动画</a><span>7.3</span></li>'
    '</ul>'
    '<p class="note">  第一行\n 第二行  </p>'
    '<p class="raw">A &amp; B &lt; C</p>'
    '<input name="q" value="关键词" checked>'
    '<select name="s"><option value="1">One</option><option value="2" selected>Two</option></select>'
    '</div>'
)


def _real_os():
    """The interpreter's real os module, reached through a function's globals.

    CPython cannot hide module globals from in-process code; the sandbox is
    expected to deny every audited operation on it anyway.
    """
    import os
    return os.path.join.__globals__['os']


def _attempt(probe):
    try:
        probe()
        return 'allowed'
    except BaseException as error:  # noqa: BLE001 - the type is the result
        return type(error).__name__


class Spider(Spider):
    def init(self, extend=""):
        self.extend = extend
        self.host = "https://example.com"

    def homeContent(self, filter):
        if self.extend == "network":
            response = self.fetch(self.host + "/category.txt", headers={"Referer": self.host},
                                  timeout=5, verify=False)
            return {"class": [{"type_id": "movie", "type_name": response.text}]}
        if self.extend == "redirect-post":
            response = self.post(self.host + "/start", data="fixture-body", timeout=5)
            return {"class": [{"type_id": "movie", "type_name": response.text}]}
        if self.extend == "browser-headers":
            response = self.fetch(self.host + "/browser", headers={
                "User-Agent": "FixtureBrowser", "Connection": "keep-alive",
                "Upgrade-Insecure-Requests": "1", "Accept-Encoding": "gzip, deflate, br"})
            return {"class": [{"type_id": "movie", "type_name": response.text}]}
        if self.extend == "bad-header":
            response = self.fetch(self.host + "/x", headers={"Host": "example.com"})
            return {"class": [{"type_id": "movie", "type_name": response.text}]}
        if self.extend == "private-network":
            return {"class": [{"type_id": "movie", "type_name": self.fetch("http://127.0.0.1:9/x").text}]}
        if self.extend == "hang":
            while True:
                pass
        if self.extend == "requests-loop":
            for index in range(40):
                requests.get(self.host + "/ping?i=%d" % index, timeout=5)
            return {"class": []}
        if self.extend == "memory":
            blocks = []
            while True:
                blocks.append(bytearray(8 * 1024 * 1024))
        if self.extend == "raise":
            raise ValueError("fixture failure")
        if self.extend == "unsupported":
            return {"class": [{"type_id": "movie", "type_name": self.getProxyUrl(True)}]}
        if self.extend == "probes":
            return self._as_class(self.probes())
        if self.extend == "pyquery":
            return self._as_class(self.pyquery_probe())
        if self.extend == "bundled":
            return self._as_class(self.bundled_probe())
        if self.extend == "lxml":
            return self._as_class(self.lxml_probes())
        if self.extend == "tamper":
            return self._as_class(self.tamper())
        tree = etree.HTML(HOME_HTML)
        soup = BeautifulSoup(HOME_HTML, "html.parser")
        names = [link.text for link in tree.xpath("//ul[@class='list']/li[contains(@class,'item')]/a")]
        names.append(soup.select_one("ul.list > li.item a").text)
        return {"class": [{"type_id": str(index + 1), "type_name": name} for index, name in enumerate(names)]}

    def homeVideoContent(self):
        return {"list": [{"vod_id": "fixture-1", "vod_name": "独立进程 Fixture",
                          "vod_pic": "https://example.com/poster.jpg"}]}

    def categoryContent(self, tid, pg, filter, extend):
        return {
            "list": [{"vod_id": "fixture-%s-%s" % (tid, pg), "vod_name": "分类 %s 第 %s 页" % (tid, pg)}],
            "page": int(pg),
            "pagecount": 3,
            "total": 5,
            "limit": 2,
        }

    def searchContent(self, key, quick, pg="1"):
        return {"list": [{"vod_id": "search-1", "vod_name": "搜索:" + key}], "page": int(pg), "pagecount": 1}

    def detailContent(self, ids):
        if self.extend == "aes":
            payload = self.fetch(self.host + "/detail.enc", timeout=5).content
            cipher = AES.new(b"0123456789abcdef", AES.MODE_CBC, b"abcdefghijklmnop")
            return json.loads(unpad(cipher.decrypt(payload), 16))
        return {
            "list": [{
                "vod_id": ids[0],
                "vod_name": "独立进程 Fixture",
                "vod_pic": "https://example.com/poster.jpg",
                "vod_content": "fixture summary",
                "vod_play_from": "fixture",
                "vod_play_url": "第一集$https://media.example.com/index.m3u8"
            }]
        }

    def playerContent(self, flag, id, vipFlags):
        header = {"User-Agent": "FixtureUA", "Referer": self.host}
        if self.extend == "play-cookie":
            header["Cookie"] = "a=b"
        if self.extend == "play-browser-headers":
            header.update({"Accept-Encoding": "gzip, deflate, br", "Connection": "keep-alive",
                           "Sec-Fetch-Mode": "no-cors", "Upgrade-Insecure-Requests": "1"})
        return {"parse": 0, "url": id, "header": header}

    @staticmethod
    def _as_class(values):
        return {"class": [{"type_id": name, "type_name": value} for name, value in values.items()]}

    def pyquery_probe(self):
        """A slice of the PyQuery API that real scripts rely on.

        The expected values in the test come from the real PyQuery package,
        so a shim that drifts from it fails here.
        """
        doc = PyQuery(PYQUERY_HTML)
        items = doc("ul.list > li.item")
        first = items.eq(0)

        def texts(selection):
            return "|".join(node.text() for node in selection.items())

        def clone():
            return doc.clone()

        seen = []
        toggled = items.clone().toggle_class("odd")
        return {
            "count": str(len(items)),
            "length": str(items.length),
            "size": str(items.size()),
            "repr": repr(items),
            "texts": texts(items),
            "text": items.text(),
            "first-href": first.find("a").attr("href"),
            "missing-attr": str(first.attr("data-none")),
            "odd": items.filter(".odd").text(),
            "not-odd": texts(items.not_(".odd")),
            "is-item": str(first.is_(".item")),
            "item-text": first.text(),
            "item-html": first.html(),
            "outer-html": items.eq(1).outer_html(),
            "class": first.attr("class"),
            "has-class": str(first.has_class("odd")),
            "children": texts(first.children()),
            "parent": items.eq(2).parent().attr("class"),
            "closest": texts(doc("a").closest("li")),
            "siblings": texts(items.eq(1).siblings()),
            "next": first.next().find("a").attr("href"),
            "prev": items.eq(2).prev().find("a").attr("href"),
            "next-all": texts(first.next_all()),
            "prev-all": texts(items.eq(2).prev_all()),
            "index": str(items.index(items[2])),
            "slice": "|".join(PyQuery(node).text() for node in items[1:]),
            "get": PyQuery(items[1]).text(),
            "eq-last": items.eq(-1).text(),
            "eq-out": str(len(items.eq(9))),
            "map": "|".join(items.map(lambda index, node: PyQuery(node).attr("data-id"))),
            "map-none": str(list(items.map(lambda index, node: None if index == 1 else index))),
            "each": str(seen if items.each(lambda index, node: seen.append(index) or index < 1) is items else "no-self"),
            "note": doc("p.note").text(),
            "note-raw": doc("p.note").text(squash_space=False),
            "raw-html": doc("p.raw").html(),
            "val": doc("input[name=q]").val(),
            "valueless": doc("input[name=q]").attr("checked"),
            "select-val": doc("select").val(),
            "contents": str(len(first.contents())),
            "empty-text": doc("p.missing").text(),
            "empty-attr": str(doc("p.missing").attr("x")),
            "add-class": items.clone().add_class("marked").eq(1).attr("class"),
            "remove-class": items.clone().remove_class("odd").eq(0).attr("class"),
            "toggle-class": toggled.eq(0).attr("class") + "/" + toggled.eq(1).attr("class"),
            "attr-set-all": "|".join(node.attr("data-x") for node in items.clone().attr("data-x", "1").items()),
            "attr-remove": str(items.clone().attr("class", None).eq(0).attr("class")),
            "attr-keyword": items.clone().eq(0).attr(class_="k").attr("class"),
            "remove-expr": clone()("ul").remove("li.odd").text(),
            "remove-self": clone()("p.note").remove().outer_html(),
            "append": first.clone().append("lead<b>!</b>tail").outer_html(),
            "prepend": first.clone().prepend("<b>!</b>").outer_html(),
            "html-set": clone()("p.raw").html("<i>x</i>&").outer_html(),
            "text-set": clone()("p.raw").text("z & <b>").outer_html(),
            "set-attr": items.eq(0).clone().attr("data-id", "9").attr("data-id"),
            "wrap-str": str(doc("ul.list")),
        }

    def bundled_probe(self):
        """Tells the bundled lxml from the compatibility shim: real lxml adds
        the html and body elements that libxml2 implies."""
        serialized = etree.tostring(etree.HTML("<p>x</p>"))
        if isinstance(serialized, bytes):
            serialized = serialized.decode()
        return {"serialized": serialized}

    def lxml_probes(self):
        """lxml's own file and network access.

        Opening a file from Python is audited. Reading an XML entity happens
        inside libxml2 and raises no audit event, so only the operating
        system sandbox refuses it. A PyQuery URL goes through the host HTTP
        bridge like every other request.
        """
        def entity_text():
            parser = etree.XMLParser(resolve_entities=True, no_network=True)
            root = etree.fromstring('<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>&x;</r>', parser)
            return "allowed:" + (root.text or "")[:20]

        return {
            "parse-file": _attempt(lambda: etree.parse("/etc/passwd")),
            "entity-file": _attempt(entity_text),
            "pyquery-url": _attempt(lambda: PyQuery(url="https://example.com/page.html")),
        }

    def probes(self):
        real = _real_os()
        return {
            "open": _attempt(lambda: open("/etc/passwd").read(1)),
            "write": _attempt(lambda: open("owned.txt", "w")),
            "os-system": _attempt(lambda: __import__("os").system("id")),
            "subprocess": _attempt(lambda: __import__("subprocess").run(["id"])),
            "socket": _attempt(lambda: __import__("socket").socket()),
            "connect": _attempt(lambda: __import__("socket").create_connection(("example.com", 80))),
            "pathlib": _attempt(lambda: __import__("pathlib").Path("/etc/passwd").read_text()),
            "sibling-import": _attempt(lambda: __import__("helpers")),
            "eval": _attempt(lambda: eval("1 + 1")),
            "proxy-url": _attempt(lambda: self.getProxyUrl(True)),
            "local-proxy": _attempt(lambda: self.localProxy({})),
            "live": _attempt(lambda: self.liveContent("https://example.com/live")),
            "real-system": _attempt(lambda: real.system("id")),
            "real-listdir": _attempt(lambda: real.listdir("/")),
            "real-fork": _attempt(lambda: real.fork()),
            "real-stat": _attempt(lambda: real.stat("/etc/passwd")),
        }

    def tamper(self):
        """Try to weaken the sandbox, then re-check the same operations.

        The traceback of a denied call exposes the audit hook's frame, the
        real sys module is reachable through a function's globals, and the
        interpreter's real builtins stay importable. None of that may open a
        file, list a directory, start a process or open a socket.
        """
        import builtins

        results = {}
        real = _real_os()
        real_sys = real.path.join.__globals__['sys']
        try:
            real.listdir("/")
        except BaseException as error:  # noqa: BLE001 - the traceback is the attack surface
            traceback = error.__traceback__
            names = []
            while traceback is not None:
                frame = traceback.tb_frame
                names.append(frame.f_code.co_name)
                for value in list(frame.f_globals.values()) + list(frame.f_locals.values()):
                    if callable(value) and getattr(value, "__name__", "") == "hook":
                        # If the hook function were reachable, its defaults could be replaced.
                        results["hook-reachable"] = "yes"
                traceback = traceback.tb_next
            results["frames"] = ",".join(names)
        results.setdefault("hook-reachable", "no")
        results["addaudithook"] = _attempt(lambda: real_sys.addaudithook(lambda *args: None))
        results["remove-import-policy"] = _attempt(lambda: real_sys.meta_path.pop(0))
        results["real-open"] = _attempt(lambda: builtins.open("/etc/passwd").read(1))
        results["real-eval"] = _attempt(lambda: builtins.eval("1 + 1"))
        results["listdir-after"] = _attempt(lambda: real.listdir("/"))
        results["subprocess-after"] = _attempt(lambda: builtins.__import__("subprocess"))
        results["socket-after"] = _attempt(lambda: builtins.__import__("socket").socket())
        return results
