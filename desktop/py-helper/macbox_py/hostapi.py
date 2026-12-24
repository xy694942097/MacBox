"""Host-controlled stand-ins for the network and platform modules that
Spider scripts import.

Everything that leaves the sandbox goes through the host HTTP bridge
(:class:`macbox_py.bridge.HttpBridge`): ``requests``, ``urllib.request`` and
``urllib3`` are thin adapters over it, and ``socket``/``ssl`` cannot open
connections at all. ``base.spider`` implements the Spider protocol on top of
the same bridge.
"""
import importlib.machinery
import json as _json
import re
import socket as _real_socket
import ssl as _real_ssl
import sys
import types
import urllib.error
import urllib.parse
import zlib

from . import bs4_shim, crypto_shim, lxml_shim, pyquery_shim
from .bridge import HostError
from .errors import UnsupportedFeature
from .htmltree import fromstring

MAX_DECODED_BYTES = 16 * 1024 * 1024

_bridge = None
_socket_timeout = None


def _module(name, package=False):
    module = types.ModuleType(name)
    module.__spec__ = importlib.machinery.ModuleSpec(name, None, is_package=package)
    if package:
        module.__path__ = []
    sys.modules[name] = module
    parent_name, _, leaf = name.rpartition('.')
    if parent_name:
        setattr(sys.modules[parent_name], leaf, module)
    return module


# --------------------------------------------------------------------------
# shared HTTP plumbing


class _Headers(dict):
    """Case-insensitive header mapping."""

    def __init__(self, items=None):
        super().__init__()
        self._names = {}
        for key, value in (items or {}).items():
            self[key] = value

    def __setitem__(self, key, value):
        self._names[key.lower()] = key
        super().__setitem__(key, value)

    def __getitem__(self, key):
        return super().__getitem__(self._names.get(key.lower(), key))

    def get(self, key, default=None):
        return super().get(self._names.get(key.lower(), key), default)

    def __contains__(self, key):
        return key.lower() in self._names

    def get_all(self, key, default=None):
        value = self.get(key)
        return default if value is None else [value]


def _header(headers, name):
    for key, value in headers.items():
        if key.lower() == name:
            return value
    return None


def _supported_encoding(headers):
    """The helper decodes gzip and deflate only, so it never asks for more."""
    if not headers:
        return headers
    result = {}
    for name, value in headers.items():
        result[name] = 'gzip, deflate' if name.lower() == 'accept-encoding' else value
    return result


def _decode_body(headers, body):
    encoding = (_header(headers, 'content-encoding') or '').lower().strip()
    if not encoding or encoding == 'identity':
        return body
    if encoding == 'gzip':
        decompressor = zlib.decompressobj(16 + zlib.MAX_WBITS)
    elif encoding == 'deflate':
        decompressor = zlib.decompressobj()
    else:
        raise HostError('沙箱不支持 %s 压缩响应' % encoding, 'network')
    try:
        decoded = decompressor.decompress(body, MAX_DECODED_BYTES)
        if decompressor.unconsumed_tail:
            raise HostError('响应解压后超过大小限制', 'limit')
        return decoded
    except zlib.error as error:
        raise HostError('响应解压失败：%s' % error, 'network')


def _perform(method, url, headers=None, body=None, timeout=None, follow_redirects=True):
    headers = _supported_encoding(headers)
    timeout_ms = None
    if isinstance(timeout, (int, float)) and not isinstance(timeout, bool):
        timeout_ms = int(float(timeout) * 1000)
    elif isinstance(timeout, (tuple, list)) and timeout:
        timeout_ms = int(float(timeout[0]) * 1000)
    response = _bridge.request(method, url, headers, body, follow_redirects, timeout_ms)
    content = _decode_body(response['headers'], response['body'])
    return response['status'], response['headers'], content, response['url']


# --------------------------------------------------------------------------
# requests


class RequestException(IOError):
    pass


class ConnectionError(RequestException):
    pass


class HTTPError(RequestException):
    pass


class Timeout(RequestException):
    pass


class URLRequired(RequestException):
    pass


class TooManyRedirects(RequestException):
    pass


class SSLError(ConnectionError):
    pass


class ProxyError(ConnectionError):
    pass


class InvalidURL(RequestException):
    pass


class MissingSchema(RequestException):
    pass


class ChunkedEncodingError(RequestException):
    pass


class ContentDecodingError(RequestException):
    pass


class JSONDecodeError(RequestException, ValueError):
    pass


def _raise_for_bridge(error):
    if error.kind == 'network':
        raise ConnectionError(str(error))
    if error.kind == 'url':
        raise InvalidURL(str(error))
    if error.kind == 'timeout':
        raise Timeout(str(error))
    raise RequestException(str(error))


def _guess_encoding(content):
    try:
        content.decode('utf-8')
        return 'utf-8'
    except UnicodeDecodeError:
        return 'gb18030'


def _declared_charset(headers):
    content_type = _header(headers, 'content-type') or ''
    for part in content_type.split(';')[1:]:
        key, _, value = part.strip().partition('=')
        if key.strip().lower() == 'charset':
            return value.strip().strip('"\'') or None
    return None


class Response:
    def __init__(self, status_code, headers, content, url):
        self.status_code = status_code
        self.headers = _Headers(headers)
        self.content = content
        self.url = url
        self.encoding = _declared_charset(headers)
        self.cookies = {}
        self.history = []
        self.reason = ''
        self.elapsed = 0

    def __bool__(self):
        return self.ok

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.close()
        return False

    @property
    def ok(self):
        return self.status_code < 400

    @property
    def apparent_encoding(self):
        return _guess_encoding(self.content)

    @property
    def text(self):
        encoding = self.encoding or _guess_encoding(self.content)
        try:
            return self.content.decode(encoding, errors='replace')
        except LookupError:
            return self.content.decode('utf-8', errors='replace')

    def json(self, **kwargs):
        try:
            return _json.loads(self.text, **kwargs)
        except ValueError as error:
            raise JSONDecodeError(str(error))

    def raise_for_status(self):
        if 400 <= self.status_code < 500:
            raise HTTPError('%d Client Error for url: %s' % (self.status_code, self.url))
        if self.status_code >= 500:
            raise HTTPError('%d Server Error for url: %s' % (self.status_code, self.url))

    def iter_content(self, chunk_size=1):
        size = max(1, int(chunk_size))
        for offset in range(0, len(self.content), size):
            yield self.content[offset:offset + size]

    def iter_lines(self, chunk_size=512, decode_unicode=False, delimiter=None):
        delimiter = b'\n' if delimiter is None else delimiter
        for line in self.content.split(delimiter):
            yield line.decode('utf-8', 'replace') if decode_unicode else line

    def close(self):
        pass


def _append_params(url, params):
    query = urllib.parse.urlencode(params, doseq=True)
    if not query:
        return url
    return url + ('&' if '?' in url else '?') + query


class _SessionCookies:
    """Small, operation-local jar. Only script-set values, never browser state."""

    def __init__(self):
        self._items = {}
        self._first_host = None

    def set(self, name, value, domain='', path='/', secure=False):
        domain = (domain or '').lower().lstrip('.')
        if not re.fullmatch(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+", name):
            raise ValueError('Cookie 名称无效')
        if not path.startswith('/') or len(name) + len(domain) + len(path) > 1024:
            raise ValueError('Cookie 范围无效')
        key = (domain, path, name)
        if value is None:
            self._items.pop(key, None)
            return
        if not isinstance(value, str) or len(value) > 4096 or re.search(r'[;\x00-\x1f\x7f]', value):
            raise ValueError('Cookie 内容无效')
        if key not in self._items and len(self._items) >= 32:
            raise ValueError('Cookie 数量超过限制')
        self._items[key] = (value, secure)

    def clear(self, domain=None, path=None, name=None):
        for key in list(self._items):
            if all(want is None or want == actual for want, actual in zip((domain, path, name), key)):
                del self._items[key]

    def get_dict(self):
        return {key[2]: item[0] for key, item in self._items.items()}

    def get(self, name, default=None):
        return self.get_dict().get(name, default)

    def header(self, url):
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname
        if not host or '\\' in parsed.netloc or '@' in parsed.netloc:
            return ''
        if self._first_host is None:
            self._first_host = host
        result = []
        for (domain, path, name), (value, secure) in self._items.items():
            if host != (domain or self._first_host) or (secure and parsed.scheme != 'https'):
                continue
            if parsed.path == path or (parsed.path or '/').startswith(path.rstrip('/') + '/'):
                result.append(name + '=' + value)
        return '; '.join(result)


def _request(method, url, params=None, data=None, json=None, headers=None,
             timeout=None, allow_redirects=True, verify=None, stream=False,
             cookies=None, proxies=None, auth=None, **kwargs):
    # The host owns proxy and TLS policy. No automatic credential loading.
    del verify, proxies, cookies, auth
    method = str(method).upper()
    if method not in ('GET', 'POST'):
        raise UnsupportedFeature('MacBox 沙箱网络桥仅支持 GET/POST（%s）' % method)
    if kwargs:
        raise UnsupportedFeature('requests 参数 %s' % ', '.join(sorted(kwargs)))
    if params:
        url = _append_params(url, params)
    request_headers = dict(headers or {})
    body = None
    if json is not None:
        body = _json.dumps(json, ensure_ascii=False).encode('utf-8')
        request_headers.setdefault('Content-Type', 'application/json')
    elif data is not None:
        if isinstance(data, (str, bytes, bytearray)):
            body = data
        elif isinstance(data, (dict, list, tuple)):
            body = urllib.parse.urlencode(data, doseq=True).encode('utf-8')
            request_headers.setdefault('Content-Type', 'application/x-www-form-urlencoded')
        else:
            body = str(data).encode('utf-8')
    try:
        status, response_headers, content, final_url = _perform(
            method, url, request_headers, body, timeout, allow_redirects)
    except HostError as error:
        _raise_for_bridge(error)
    return Response(status, response_headers, content, final_url)


def _install_requests():
    requests = _module('requests', package=True)
    requests.__doc__ = 'MacBox 沙箱内的受限 requests：所有请求经宿主 HTTP 桥，verify 参数被忽略。'
    requests.request = _request
    requests.get = lambda url, **kwargs: _request('GET', url, **kwargs)
    requests.post = lambda url, **kwargs: _request('POST', url, **kwargs)
    requests.head = lambda url, **kwargs: _request('HEAD', url, **kwargs)
    requests.Response = Response
    requests.exceptions = _module('requests.exceptions')
    for name, value in (
        ('RequestException', RequestException), ('ConnectionError', ConnectionError),
        ('HTTPError', HTTPError), ('Timeout', Timeout), ('URLRequired', URLRequired),
        ('TooManyRedirects', TooManyRedirects), ('SSLError', SSLError),
        ('ProxyError', ProxyError), ('InvalidURL', InvalidURL),
        ('MissingSchema', MissingSchema), ('ChunkedEncodingError', ChunkedEncodingError),
        ('ContentDecodingError', ContentDecodingError), ('JSONDecodeError', JSONDecodeError),
    ):
        setattr(requests.exceptions, name, value)
        setattr(requests, name, value)

    class Session:
        def __init__(self):
            self.headers = {}
            self.cookies = _SessionCookies()
            self.params = {}
            self.verify = True
            self.timeout = None

        def request(self, method, url, **kwargs):
            merged = dict(self.headers)
            merged.update(kwargs.pop('headers', None) or {})
            cookie = self.cookies.header(url)
            if cookie and not any(key.strip().lower() == 'cookie' for key in merged):
                merged['Cookie'] = cookie
            params = kwargs.pop('params', None)
            if self.params or params:
                combined = dict(self.params)
                combined.update(params or {})
                kwargs['params'] = combined
            if kwargs.get('timeout') is None:
                kwargs['timeout'] = self.timeout
            return _request(method, url, headers=merged, **kwargs)

        def get(self, url, **kwargs):
            return self.request('GET', url, **kwargs)

        def post(self, url, **kwargs):
            return self.request('POST', url, **kwargs)

        def head(self, url, **kwargs):
            return self.request('HEAD', url, **kwargs)

        def close(self):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            self.close()
            return False

    requests.Session = Session
    requests.session = Session
    packages = _module('requests.packages', package=True)
    return requests, packages


# --------------------------------------------------------------------------
# urllib.request / urllib3 / ssl / socket


class _UrlRequest:
    def __init__(self, url, data=None, headers=None, origin_req_host=None,
                 unverifiable=False, method=None):
        self.full_url = url
        self.data = data
        self.headers = dict(headers or {})
        self.origin_req_host = origin_req_host
        self.unverifiable = unverifiable
        self.method = method

    def add_header(self, key, value):
        self.headers[key] = value

    def add_unredirected_header(self, key, value):
        self.headers[key] = value

    def has_header(self, key):
        return key in self.headers

    def get_header(self, key, default=None):
        return self.headers.get(key, default)

    def remove_header(self, key):
        self.headers.pop(key, None)

    def get_method(self):
        if self.method is not None:
            return self.method
        return 'POST' if self.data is not None else 'GET'


class _UrlResponse:
    def __init__(self, status, headers, content, url):
        self.status = status
        self.code = status
        self.reason = ''
        self.msg = ''
        self.headers = _Headers(headers)
        self._content = content
        self._url = url
        self._offset = 0

    def read(self, amount=None):
        if amount is None:
            data = self._content[self._offset:]
            self._offset = len(self._content)
        else:
            data = self._content[self._offset:self._offset + amount]
            self._offset += len(data)
        return data

    def readline(self, limit=-1):
        end = self._content.find(b'\n', self._offset)
        end = len(self._content) if end < 0 else end + 1
        if limit and limit > 0:
            end = min(end, self._offset + limit)
        data = self._content[self._offset:end]
        self._offset = end
        return data

    def readlines(self):
        return self._content.splitlines(True)

    def __iter__(self):
        return iter(self.readlines())

    def info(self):
        return self.headers

    def getcode(self):
        return self.status

    def geturl(self):
        return self._url

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.close()
        return False


def _urlopen(url_or_request, data=None, timeout=None, context=None, **_kwargs):
    del context  # The bridge always verifies TLS with the host trust store.
    if isinstance(url_or_request, _UrlRequest):
        request = url_or_request
        url = request.full_url
        body = data if data is not None else request.data
        headers = request.headers
        method = 'POST' if data is not None else request.get_method()
    else:
        url = url_or_request.decode('utf-8') if isinstance(url_or_request, bytes) else url_or_request
        body = data
        headers = {}
        method = 'POST' if data is not None else 'GET'
    if method not in ('GET', 'POST'):
        raise UnsupportedFeature('MacBox 沙箱网络桥仅支持 GET/POST（%s）' % method)
    try:
        status, response_headers, content, final_url = _perform(method, url, headers, body, timeout, True)
    except HostError as error:
        raise urllib.error.URLError(str(error))
    if status >= 400:
        raise urllib.error.HTTPError(final_url, status, '', _Headers(response_headers), None)
    return _UrlResponse(status, response_headers, content, final_url)


class _Handler:
    def __init__(self, *_args, **_kwargs):
        pass


class _Opener:
    def __init__(self):
        self.addheaders = []

    def open(self, url, data=None, timeout=None):
        request = url if isinstance(url, _UrlRequest) else _UrlRequest(url, data=data)
        for key, value in self.addheaders:
            if not request.has_header(key):
                request.add_header(key, value)
        return _urlopen(request, data=data, timeout=timeout)

    def close(self):
        pass


def _install_urllib():
    import urllib
    request = _module('urllib.request')
    request.__doc__ = 'MacBox 沙箱内的受限 urllib.request：请求经宿主 HTTP 桥。'
    request.Request = _UrlRequest
    request.urlopen = _urlopen
    request.build_opener = lambda *handlers: _Opener()
    request.HTTPSHandler = _Handler
    request.HTTPHandler = _Handler
    request.HTTPCookieProcessor = _Handler
    request.HTTPRedirectHandler = _Handler
    request.ProxyHandler = _Handler
    for name in ('quote', 'unquote', 'quote_plus', 'unquote_plus', 'urlencode',
                 'urlparse', 'urlsplit', 'urljoin', 'parse_qs', 'parse_qsl'):
        setattr(request, name, getattr(urllib.parse, name))
    urllib.request = request


def _install_urllib3():
    urllib3 = _module('urllib3', package=True)
    urllib3.__doc__ = 'MacBox 沙箱内的受限 urllib3：请求经宿主 HTTP 桥。'
    urllib3.disable_warnings = lambda category=None: None

    class _Urllib3Response:
        def __init__(self, status, headers, content, url):
            self.status = status
            self.headers = _Headers(headers)
            self.data = content
            self.url = url

        def geturl(self):
            return self.url

        def read(self, amount=None):
            return self.data if amount is None else self.data[:amount]

    class PoolManager:
        def __init__(self, *_args, **_kwargs):
            pass

        def request(self, method, url, headers=None, body=None, timeout=None, **kwargs):
            kwargs.pop('proxies', None)
            try:
                status, response_headers, content, final_url = _perform(
                    method, url, headers, body, timeout, True)
            except HostError as error:
                _raise_for_bridge(error)
            return _Urllib3Response(status, response_headers, content, final_url)

        def urlopen(self, method, url, **kwargs):
            return self.request(method, url, **kwargs)

        def clear(self):
            pass

    urllib3.PoolManager = PoolManager
    urllib3.ProxyManager = PoolManager
    exceptions = _module('urllib3.exceptions')

    class InsecureRequestWarning(Warning):
        pass

    class HTTPWarning(Warning):
        pass

    class MaxRetryError(Exception):
        pass

    class ProtocolError(Exception):
        pass

    for name, value in (
        ('InsecureRequestWarning', InsecureRequestWarning), ('HTTPWarning', HTTPWarning),
        ('MaxRetryError', MaxRetryError), ('ProtocolError', ProtocolError),
        ('SSLError', SSLError),
    ):
        setattr(exceptions, name, value)
        setattr(urllib3, name, value)
    return urllib3


def _install_ssl_and_socket():
    ssl_module = _module('ssl')
    ssl_module.__doc__ = 'MacBox 沙箱内的受限 ssl：TLS 由宿主校验，证书设置被忽略。'

    class _Context:
        def __init__(self):
            self.check_hostname = True
            self.verify_mode = 2
            self.options = 0
            self.protocol = 16

        def load_verify_locations(self, *_args, **_kwargs):
            pass

        def set_ciphers(self, _ciphers):
            pass

        def wrap_socket(self, *_args, **_kwargs):
            raise UnsupportedFeature('沙箱不提供 TLS 套接字（网络只能经宿主 HTTP 桥）')

    ssl_module.create_default_context = lambda *_args, **_kwargs: _Context()
    ssl_module._create_unverified_context = ssl_module.create_default_context
    ssl_module.CERT_NONE = 0
    ssl_module.CERT_OPTIONAL = 1
    ssl_module.CERT_REQUIRED = 2
    ssl_module.PROTOCOL_TLS = 2
    ssl_module.PROTOCOL_TLS_CLIENT = 16
    ssl_module.PROTOCOL_TLSv1_2 = 5
    ssl_module.SSLError = _real_ssl.SSLError
    ssl_module.SSLCertVerificationError = _real_ssl.SSLCertVerificationError

    socket_module = _module('socket')
    socket_module.__doc__ = 'MacBox 沙箱内的受限 socket：不提供直连，脚本自建本地代理不可用。'
    socket_module.AF_INET = 2
    socket_module.AF_INET6 = 10
    socket_module.SOCK_STREAM = 1
    socket_module.SOCK_DGRAM = 2
    socket_module.timeout = TimeoutError
    socket_module.gaierror = _real_socket.gaierror
    socket_module.error = OSError

    def setdefaulttimeout(value):
        global _socket_timeout
        _socket_timeout = value

    socket_module.setdefaulttimeout = setdefaulttimeout
    socket_module.getdefaulttimeout = lambda: _socket_timeout
    socket_module.gethostname = lambda: 'localhost'

    def no_direct_connection(*_args, **_kwargs):
        raise UnsupportedFeature('沙箱不提供直连套接字（本地代理不可用，网络只能经宿主 HTTP 桥）')

    socket_module.create_connection = no_direct_connection
    socket_module.getaddrinfo = no_direct_connection

    class _Socket:
        def __init__(self, *_args, **_kwargs):
            no_direct_connection()

    socket_module.socket = _Socket


# --------------------------------------------------------------------------
# com.github.catvod and base.spider


def _install_catvod():
    _module('com', package=True)
    _module('com.github', package=True)
    catvod = _module('com.github.catvod', package=True)

    class Proxy:
        @staticmethod
        def getUrl(local=True):
            raise UnsupportedFeature('本地代理地址 (Proxy.getUrl)')

        @staticmethod
        def createResponse(*_args, **_kwargs):
            raise UnsupportedFeature('本地代理响应 (Proxy.createResponse)')

    catvod.Proxy = Proxy
    crawler = _module('com.github.catvod.crawler')

    class _JavaSpider:
        @staticmethod
        def danmakuUrl(*_args, **_kwargs):
            raise UnsupportedFeature('弹幕地址 (danmakuUrl)')

    crawler.Spider = _JavaSpider


def _install_base_spider(requests):
    _module('base', package=True)
    spider_module = _module('base.spider')
    spider_module.__doc__ = 'MacBox 宿主提供的 Spider 基类：网络经宿主 HTTP 桥，本地代理与直播不可用。'

    class Spider:
        def __init__(self):
            self.extend = ''

        def _store(self):
            # Scripts may define their own __init__ without calling super().
            return self.__dict__.setdefault('_cache', {})

        # -- protocol -----------------------------------------------------
        def init(self, extend=''):
            pass

        def getName(self):
            return getattr(self, 'name', '')

        def homeContent(self, filter):
            return {'class': []}

        def homeVideoContent(self):
            return {'list': []}

        def categoryContent(self, tid, pg, filter, extend):
            return {'list': []}

        def detailContent(self, ids):
            return {'list': []}

        def searchContent(self, key, quick, pg='1'):
            return {'list': []}

        def playerContent(self, flag, id, vipFlags):
            return {}

        def isVideoFormat(self, url):
            return False

        def manualVideoCheck(self):
            return False

        def action(self, action):
            return {}

        def destroy(self):
            pass

        def getDependence(self):
            return []

        # -- host API -----------------------------------------------------
        def fetch(self, url, headers=None, timeout=None, allow_redirects=True,
                  verify=True, stream=False, **kwargs):
            del verify  # TLS is always verified by the host bridge.
            return requests.get(url, headers=headers, timeout=timeout,
                                allow_redirects=allow_redirects, stream=stream, **kwargs)

        def post(self, url, headers=None, data=None, json=None, timeout=None,
                 verify=True, allow_redirects=True, **kwargs):
            del verify
            return requests.post(url, headers=headers, data=data, json=json,
                                 timeout=timeout, allow_redirects=allow_redirects, **kwargs)

        def html(self, text):
            return fromstring(text.text if hasattr(text, 'text') else text)

        def getCache(self, key):
            return self._store().get(key)

        def setCache(self, key, value):
            self._store()[key] = value

        def log(self, obj):
            if isinstance(obj, (dict, list)):
                print(_json.dumps(obj, ensure_ascii=False))
            else:
                print(obj)

        @staticmethod
        def link(name, target):
            if not isinstance(target, dict):
                raise TypeError('link 的 target 必须是 dict')
            payload = _json.dumps(target, ensure_ascii=False, separators=(',', ':'), allow_nan=False)
            return '[a=cr:%s/]%s[/a]' % (payload, name)

        @staticmethod
        def page(items, pg, limit, total=None):
            page_number = max(1, int(pg))
            if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
                raise ValueError('page 的 limit 必须是正整数')
            if total is None:
                total = len(items)
                items = items[(page_number - 1) * limit:page_number * limit]
            if isinstance(total, bool) or not isinstance(total, int) or total < 0:
                raise ValueError('page 的 total 不能为负数')
            page_count = max(1, (total + limit - 1) // limit)
            return {'list': items, 'page': page_number, 'pagecount': page_count,
                    'limit': limit, 'total': total}

        # -- deliberately unsupported -------------------------------------
        def getProxyUrl(self, local=True):
            raise UnsupportedFeature('本地代理地址 (getProxyUrl)')

        def proxyUrl(self, params=None, local=True):
            raise UnsupportedFeature('本地代理地址 (proxyUrl)')

        def localProxy(self, params):
            raise UnsupportedFeature('本地代理 (localProxy)')

        def proxy(self, params):
            raise UnsupportedFeature('本地代理 (proxy)')

        def liveContent(self, url):
            raise UnsupportedFeature('直播 (liveContent)')

        def danmaku(self, id, emit):
            raise UnsupportedFeature('弹幕 (danmaku)')

        def loadSpider(self, name):
            raise UnsupportedFeature('加载其他 Spider (loadSpider)')

        def loadModule(self, name):
            raise UnsupportedFeature('加载模块 (loadModule)')

        def getActivity(self):
            raise UnsupportedFeature('Android Activity (getActivity)')

    spider_module.Spider = Spider
    return Spider


def install(bridge):
    """Register the network shims. Call before the bundled third-party
    packages are loaded, so that a package importing ``urllib.request``
    gets the bridged one. Returns the ``requests`` module for
    :func:`install_spider`."""
    global _bridge
    _bridge = bridge
    requests, packages = _install_requests()
    _install_urllib()
    urllib3 = _install_urllib3()
    packages.urllib3 = urllib3
    _install_ssl_and_socket()
    _install_catvod()
    return requests


def install_spider(requests, bundled=()):
    """Register the compatibility shims that the bundled packages do not
    replace, then ``base.spider``. ``bundled`` lists the top-level names
    the real packages provide."""
    if 'Crypto' not in bundled:
        crypto_shim.install()
    if 'lxml' not in bundled:
        lxml_shim.install()
    if 'bs4' not in bundled:
        bs4_shim.install()
    if 'pyquery' not in bundled:
        pyquery_shim.install()
    return _install_base_spider(requests)
