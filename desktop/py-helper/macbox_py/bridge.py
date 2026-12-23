"""Line-delimited JSON protocol between the MacBox host and this helper.

Only file descriptor 3 carries protocol messages. stdout and stderr are
untrusted guest output (prints, warnings) and the host never parses them.

The host writes one invocation line to stdin and closes it. After that the
helper talks to the host over fd 3:

    helper -> host  {"type":"httpRequest",  "id", "method", "url", "headers",
                     "bodyBase64", "followRedirects", "timeoutMs"}
    host -> helper  {"type":"httpResponse", "id", "ok", "status", "headers",
                     "bodyBase64", "url", "error"}
    helper -> host  {"type":"result", "id":"operation", "value"|"error"}

Guest code can reach this module through Python frame and attribute tricks, so
every argument is validated again here and the host re-validates everything it
receives.
"""
import base64
import json
import os
import resource
import sys
import time

PROTOCOL_FD = 3
MAX_LINE_BYTES = 8 * 1024 * 1024
MAX_REQUEST_BODY_BYTES = 256 * 1024

_read = os.read
_write = os.write


class BridgeError(Exception):
    """The protocol channel itself failed."""


class HostError(Exception):
    """A host-side or policy failure that guest code is allowed to see."""

    def __init__(self, message, kind='host'):
        super().__init__(message)
        self.kind = kind


def current_rss_bytes():
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return usage if sys.platform == 'darwin' else usage * 1024


def read_invocation():
    """Read the single invocation line from stdin (fd 0)."""
    chunks = []
    total = 0
    while True:
        chunk = _read(0, 65536)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_LINE_BYTES:
            raise BridgeError('invocation too large')
        chunks.append(chunk)
        if b'\n' in chunk:
            break
    line = b''.join(chunks).split(b'\n', 1)[0]
    if not line:
        raise BridgeError('empty invocation')
    return json.loads(line.decode('utf-8'))


def send(message):
    data = (json.dumps(message, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
    view = memoryview(data)
    while view:
        written = _write(PROTOCOL_FD, view)
        view = view[written:]


def read_message():
    chunks = []
    total = 0
    while True:
        chunk = _read(PROTOCOL_FD, 65536)
        if not chunk:
            raise BridgeError('protocol channel closed')
        total += len(chunk)
        if total > MAX_LINE_BYTES:
            raise BridgeError('protocol line too large')
        chunks.append(chunk)
        if b'\n' in chunk:
            break
    return json.loads(b''.join(chunks).split(b'\n', 1)[0].decode('utf-8'))


class HttpBridge:
    """The only way out of the sandbox: one validated request at a time."""

    def __init__(self, limits):
        self._max_requests = int(limits['maxRequests'])
        self._max_memory_bytes = int(limits['maxMemoryBytes'])
        self._request_timeout_ms = int(limits['requestTimeoutMs'])
        self._deadline = time.monotonic() + int(limits['operationTimeoutMs']) / 1000.0
        self._requests = 0
        self._next_id = 0

    def _check_budget(self):
        if self._requests >= self._max_requests:
            raise HostError('网络请求数超过限制', 'limit')
        if time.monotonic() >= self._deadline:
            raise HostError('操作已超时', 'timeout')
        if current_rss_bytes() > self._max_memory_bytes:
            raise HostError('内存占用超过限制', 'limit')

    def request(self, method, url, headers=None, body=None, follow_redirects=True, timeout_ms=None):
        self._check_budget()
        if not isinstance(url, str) or not url or len(url) > 4096:
            raise HostError('请求地址无效', 'url')
        method = str(method).upper()
        if method not in ('GET', 'POST'):
            raise HostError('网络桥仅允许 GET/POST', 'method')
        clean_headers = {}
        if headers is not None:
            if not isinstance(headers, dict) or len(headers) > 32:
                raise HostError('请求头无效', 'headers')
            for name, value in headers.items():
                if not isinstance(name, str) or not isinstance(value, str):
                    raise HostError('请求头必须是字符串', 'headers')
                if len(name) > 200 or len(value) > 4096 or '\r' in value or '\n' in value or '\n' in name:
                    raise HostError('请求头内容无效', 'headers')
                clean_headers[name] = value
        body_base64 = None
        if body is not None:
            if isinstance(body, str):
                body = body.encode('utf-8')
            if not isinstance(body, (bytes, bytearray)):
                raise HostError('请求体无效', 'body')
            body = bytes(body)
            if len(body) > MAX_REQUEST_BODY_BYTES:
                raise HostError('请求体超过大小限制', 'limit')
            body_base64 = base64.b64encode(body).decode('ascii')
        if not isinstance(follow_redirects, bool):
            follow_redirects = True
        remaining_ms = int((self._deadline - time.monotonic()) * 1000)
        limit_ms = max(1, min(self._request_timeout_ms, remaining_ms))
        if isinstance(timeout_ms, (int, float)) and not isinstance(timeout_ms, bool) and timeout_ms > 0:
            limit_ms = max(1, min(limit_ms, int(timeout_ms)))
        self._requests += 1
        self._next_id += 1
        request_id = str(self._next_id)
        send({
            'type': 'httpRequest',
            'id': request_id,
            'method': method,
            'url': url,
            'headers': clean_headers,
            'bodyBase64': body_base64,
            'followRedirects': follow_redirects,
            'timeoutMs': limit_ms,
        })
        message = read_message()
        if message.get('type') != 'httpResponse' or message.get('id') != request_id:
            raise BridgeError('unexpected host message')
        if not message.get('ok'):
            raise HostError(str(message.get('error') or '网络请求失败'), 'network')
        raw_body = message.get('bodyBase64')
        body_bytes = base64.b64decode(raw_body) if isinstance(raw_body, str) else b''
        response_headers = message.get('headers')
        if not isinstance(response_headers, dict):
            response_headers = {}
        return {
            'status': int(message.get('status') or 0),
            'headers': {str(k): str(v) for k, v in response_headers.items()},
            'body': body_bytes,
            'url': str(message.get('url') or url),
        }
