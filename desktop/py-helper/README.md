# Python Spider helper

This directory contains MacBox's sandboxed runtime for TVBox/FongMi Python
Spider sources: a `type=3` (or `python` / `py`) entry whose `api` points at one
`.py` file. Everything else that only mentions Python (a shared root spider, a
`py_` key, a `.py` path inside a JAR) stays unsupported, because there is no
single script to run.

Python sources are untrusted code. They run only through this helper, never by
importing or executing them in the MacBox process. Each source must be enabled
individually, and the runtime is macOS-only because the sandbox is the system's
`sandbox-exec`.

## Build and test

From `desktop/`:

```sh
npm run build:py   # every module must be present and parse; nothing is executed
npm run test:py    # runs tests/pythonSpider.test.ts against the real helper
```

The helper ships as source (`extraResources: py-helper -> py-helper`). It needs
a Python 3.9+ interpreter; `MACBOX_PY_SPIDER_PYTHON` overrides the well-known
locations that are probed otherwise.

`npm run build:py` also installs the third-party bundle described below under
`py-helper/vendor/` (not committed). `MACBOX_PY_SPIDER_VENDOR=skip` skips that
step; the helper then falls back to its own compatibility shims.

## Third-party bundle

Spider scripts are written against real libraries, so the helper prefers them
to the compatibility shims in this directory. `npm run build:py` downloads
these wheels, verifies their SHA-256 and unpacks them into
`py-helper/vendor/<interpreter tag>`:

| Package | Version | License |
| --- | --- | --- |
| lxml | 6.2.1 (CPython 3.9, universal2) | BSD-3-Clause |
| pyquery | 2.0.1 | BSD |
| cssselect | 1.3.0 | BSD-3-Clause |
| beautifulsoup4 | 4.12.3 | MIT |
| soupsieve | 2.8.4 | MIT |

The licence files ship in each package's `*.dist-info` directory. The wheels
target the Python 3.9 that macOS installs in `/usr/bin`; pyquery 2.0.1 is the
newest release that installs there, because 2.1.0 needs a cssselect that has no
3.9 build. On any other interpreter the helper uses its shims.

The host passes `packages` with every operation: `auto` (the default) loads
the bundle when it is installed, `bundled` requires it, `shim` never loads it.
Loading the bundle adds the modules these packages import (`inspect`, `logging`,
`ast`, `dis`, `tokenize`, `opcode`, `token`, `atexit`, `weakref`, `cssselect`,
`soupsieve`) to the import allow-list. `Crypto` stays a shim: pycryptodome
needs `ctypes`, which the sandbox refuses.

## Process model

One model operation is one short-lived helper process:

```
/usr/bin/sandbox-exec -p <profile> <python> -I -S -B -X utf8 macbox_py_helper.py
```

- The script source is fetched by the host and handed to the helper as one JSON
  line on stdin. It is never written to disk.
- The protocol is JSON lines on file descriptor 3 only. Standard output and
  error are untrusted guest logs: they are drained, kept as a bounded tail for
  diagnostics and never parsed as protocol messages.
- The working directory, `HOME` and `TMPDIR` are an empty temporary directory
  that is removed when the operation ends, including after failures.
- The helper exits through `os._exit` right after sending its result.

| Limit | Default |
| --- | --- |
| Operation deadline | 30 s |
| Per-request timeout | 10 s (a script may ask for less) |
| Bridge requests per operation | 16 |
| Response size / total | 4 MiB / 16 MiB |
| Script size / result size | 2 MiB / 5 MiB |
| Resident memory (host watchdog) | 384 MiB |

## Layers

1. **Operating system profile.** Deny by default. The helper may read and
   execute only the interpreter's own files and this directory; it may not
   write anywhere, open a socket or start another process.
2. **Self-test.** Before loading anything, the helper confirms that the profile
   really denies reading `/etc/passwd` and `/etc/hosts`, listing `/Users` and
   connecting to a host probe port. It exits with code 78 otherwise.
3. **In-process policy.** An import allow-list, an audit hook that denies file
   access, imports outside the allow-list and process/socket/other module
   namespaces, restricted builtins, and `os`/`sys` shims without file or process
   functions. Resource limits cap file size, core dumps, processes and CPU time.
4. **Host bridge.** Network access is only `GET`/`POST` through MacBox's Spider
   HTTP client: public HTTP(S) addresses only, TLS always verified (`verify=False`
   is ignored), no credentials in URLs, at most 5 manual redirects with cookies
   and authorization dropped across origins. A request may not set `Host` or
   `Content-Length`; hop-by-hop headers (`Connection`, `Keep-Alive`, `Upgrade`,
   `Transfer-Encoding`, `Proxy-*`, ...) are dropped, and `Accept-Encoding` is
   replaced with `gzip, deflate`. `proxies=`, `cookies=` and `auth=` arguments
   are ignored. A `Session` has a temporary `cookies` jar with `set`, `get`,
   `get_dict` and `clear`. Only values set by that script in that session
   are available, up to 32 entries. They are scoped to the exact host
   (the session's first host if unspecified), path and `secure` flag.
   No browser cookies or response `Set-Cookie` headers are imported.
   Redirects to a different path also drop the cookie header.
   The host also enforces the deadline, the request and size limits
   and the memory watchdog.

   In the app the client is Chromium's own network stack
   (`src/main/spiderNetClient.ts`), so a request follows the session proxy: the
   process `http_proxy` / `https_proxy` / `all_proxy` / `no_proxy` variables when
   they are set, the system proxy otherwise. The target name is resolved and
   checked before the request. A direct connection that then lands on a loopback,
   private, link-local or reserved address is cancelled before the response is
   handed over; through a proxy the proxy resolves the target, so only the first
   check applies. Chromium decodes compressed responses itself, so
   `Content-Encoding` and `Content-Length` are removed from the headers the
   helper sees (kept for a 206 response). The CSP Spider and media streams still
   use the Node client (`src/main/spiderNetwork.ts`), which pins the validated
   address and connects directly.

## Protocol mapping

| MacBox operation | Spider method |
| --- | --- |
| `categories` | `homeContent(True)` |
| `homeVod` | `homeVideoContent()` |
| `videos` | `categoryContent(tid, str(page), False, extend)` |
| `search` | `searchContent(keyword, False, str(page))` |
| `detail` | `detailContent([id])` |
| `play` | `playerContent(flag, episodeURL, [])` |

`init(extend)` receives the source's `ext`; an object `ext` in the
configuration reaches the script as compact JSON. Results are the usual
`{"class": [...]}`, `{"list": [...], "page", "pagecount", ...}` and
`{"list": [{... "vod_play_from", "vod_play_url"}]}` shapes and are parsed by the
same catalog/detail code as every other source. Episode URLs stay opaque and
are resolved one at a time by the playback resolver.

Missing `homeVideoContent`, `{}` and empty home lists open the first available
category. An unnamed detail can reuse the selected card or history title only
for the same video ID. If `playerContent` returns `url` as alternating
quality labels and URLs (up to 64 pairs), the first acceptable address in
source order is selected locally. Only that address enters normal playback
resolution. MacBox does not probe or retry the other qualities.

## Compatibility layer

All of these are host-controlled stand-ins that route through the bridge:

- `base.spider.Spider` with `fetch`, `post`, `html`, `getCache`, `setCache`,
  `log`, `link`, `page`;
- `requests` (`get`, `post`, `head`, `request`, `Session`, `Response`,
  `exceptions`);
- `urllib.request` (`Request`, `urlopen`, `build_opener`, handlers) and
  `urllib3` (`disable_warnings`, `PoolManager`, `exceptions`);
- `ssl` (verification is always on) and `socket` (no direct connections);
- `lxml.etree` / `lxml.html` (HTML tree plus an XPath 1.0 subset) and `bs4`
  (`BeautifulSoup`, `find`, `find_all`, `select`, `select_one`, `text`);
- `pyquery` (`PyQuery`: CSS subset selection, `items`/`eq`/`find`, `text`,
  `attr`, `html`, traversal, class helpers, `remove`/`append`/`prepend`);
- `Crypto` (AES ECB/CBC/CTR, MD5/SHA1/SHA256, `Util.Padding`, `Util.Counter`,
  `Random`).

The `lxml`, `bs4` and `pyquery` entries apply only when the bundle is not
loaded; `Crypto` always does.

## Deliberately unsupported

These raise `UnsupportedFeature`, which the host reports as "该 Python Spider
需要 MacBox 暂不支持的能力" instead of a generic failure:

- proxy features: `getProxyUrl`, `proxyUrl`, `localProxy`, `proxy`,
  `com.github.catvod.Proxy.getUrl`;
- `liveContent`, `danmaku`, `loadSpider`, `loadModule`, `getActivity`;
- HTTP methods other than `GET` and `POST`;
- direct sockets, subprocesses, file access and imports of sibling modules
  (`from base.spider import Spider` is the only project import);
- AES modes other than ECB/CBC/CTR, ARC4, RSA, and counters with a suffix or
  little-endian layout.

Playback follows the same rules as JS and Android Spiders: `parse=0` plays the
returned URL directly, `parse=1` goes through the isolated web sniffer,
`json:`/`parse:` prefixes are refused, and only safe request headers are
accepted for playback (a `Cookie` or `Authorization` header is rejected).
Scripts often pass their whole browser header set to `playerContent`; browser
and transport fields (`Accept-Encoding`, `Connection`, `Sec-Fetch-*`, ...) are
ignored for that reason, and everything else still has to pass the strict
shared check.

## Known limits

- Python cannot hide module globals from in-process code: the real `os`, `sys`
  and `builtins` stay reachable (for example through a function's
  `__globals__`). The audit hook denies their audited operations, and the
  operating system profile is the actual boundary. The test-only `audit` mode
  runs without that profile; production refuses to start when
  `/usr/bin/sandbox-exec` is missing.
- On Python 3.9 a hook cannot stop `sys.addaudithook`. Added hooks can only
  make the sandbox stricter and hooks cannot be removed, so this does not open
  a path around the policy.
- `exec` and `compile` are not denied by the hook. The guest's builtins do not
  expose them, and using the real ones grants nothing beyond what is already
  reachable.
- Metadata probes such as `os.stat` are blocked only by the operating system
  profile.
- The bundled lxml opens files and resolves XML entities inside libxml2's own
  C code, which raises no audit event: `etree.parse('/etc/passwd')` and an
  external entity are refused by the operating system profile, not by the
  in-process hook. The same holds for URLs that libxml2 fetches itself. The
  test-only `audit` mode therefore does not stop them; production does.
- The compatibility shims (HTML tree, XPath, BeautifulSoup, PyQuery, Crypto)
  are subsets, not the real libraries; a script that depends on an
  unimplemented corner fails with a normal Python error when no bundle is
  installed. The PyQuery shim is checked against the real package on a fixed
  probe (`tests/fixtures/python/spider_fixture.py`, ext `pyquery`); the
  expected values come from the bundled pyquery 2.0.1 with lxml 6.2.1.
- The shim HTML tree does not add the `<head>` and `<body>` elements that
  libxml2 implies, and it does not wrap a fragment in a `<div>` the way
  `lxml.html.fromstring` does. Selectors that anchor on those (`/html/body/...`,
  `body > div`, `parents()`) see a different shape; selectors that search by
  tag, class, id or attribute do not.
- Markup is serialized in HTML style, so boolean attributes are written
  without a value (`<input checked>`).
- Threads are allowed; new processes are not.

## Layout

| File | Role |
| --- | --- |
| `macbox_py_helper.py` | entry point: self-test, sealing, one operation |
| `macbox_py/bridge.py` | protocol messages and the host HTTP bridge client |
| `macbox_py/sandbox.py` | allow-lists, audit hook, builtins/`os`/`sys` shims, limits |
| `macbox_py/spider.py` | loads the script and maps operations to Spider methods |
| `macbox_py/hostapi.py` | `requests`, `urllib`, `urllib3`, `ssl`, `socket`, `base.spider` |
| `macbox_py/packages.py` | loads the bundled third-party packages |
| `macbox_py/lxml_shim.py`, `htmltree.py`, `xpath.py` | HTML tree and XPath engine |
| `macbox_py/bs4_shim.py` | BeautifulSoup subset |
| `macbox_py/pyquery_shim.py` | PyQuery subset |
| `macbox_py/crypto_shim.py`, `aes.py` | Crypto subset and AES implementation |
