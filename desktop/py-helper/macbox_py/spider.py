"""Loads one Spider source and calls exactly one protocol method.

One helper process handles one operation: the script is compiled and executed
inside the sealed sandbox, ``init`` runs, a single method is called and the
JSON result is sent back. Nothing is kept between operations.
"""
import json
import types

from .errors import UnsupportedFeature

OPERATIONS = ('categories', 'homeVod', 'videos', 'search', 'detail', 'play')


class SpiderProtocolError(Exception):
    """The script does not follow the Spider protocol."""


def _json_default(value):
    if isinstance(value, (bytes, bytearray)):
        return bytes(value).decode('utf-8', 'replace')
    raise TypeError('Spider 返回了无法序列化的 %s' % type(value).__name__)


def load(source, filename, guest_builtins):
    code = compile(source, filename, 'exec')
    module = types.ModuleType('macbox_guest_spider')
    module.__dict__['__builtins__'] = guest_builtins
    module.__dict__['__file__'] = filename
    module.__dict__['__package__'] = ''
    module.__dict__['__spec__'] = None
    module.__dict__['__loader__'] = None
    exec(code, module.__dict__)
    return module


def create(module, ext):
    spider_class = getattr(module, 'Spider', None)
    if not isinstance(spider_class, type):
        raise SpiderProtocolError('脚本未定义 Spider 类')
    instance = spider_class()
    init = getattr(instance, 'init', None)
    if callable(init):
        try:
            init(ext)
        except TypeError as error:
            # A few scripts declare init(self) without the ext parameter.
            if 'positional argument' not in str(error):
                raise
            init()
    return instance


def call(instance, operation, args):
    if operation == 'categories':
        method, call_args = instance.homeContent, (True,)
    elif operation == 'homeVod':
        method, call_args = getattr(instance, 'homeVideoContent', None), ()
        if method is None:
            return {'list': []}
    elif operation == 'videos':
        extend = args.get('extend')
        method = instance.categoryContent
        call_args = (args['categoryId'], str(args['page']), False, extend if isinstance(extend, dict) else {})
    elif operation == 'search':
        method, call_args = instance.searchContent, (args['keyword'], False, str(args.get('page', 1)))
    elif operation == 'detail':
        method, call_args = instance.detailContent, ([args['videoId']],)
    elif operation == 'play':
        method = instance.playerContent
        call_args = (args.get('flag') or '', args['episodeURL'], [])
    else:
        raise SpiderProtocolError('不允许调用未知 Python Spider 方法 %s' % operation)
    result = method(*call_args)
    if operation == 'homeVod' and result == {}:
        return {'list': []}
    if not isinstance(result, (dict, list)):
        raise SpiderProtocolError('%s() 必须返回 dict 或 list' % method.__name__)
    return result


def run(invocation, guest_builtins):
    """Compile, initialise and call the script; return the encoded result."""
    operation = invocation.get('operation')
    if operation not in OPERATIONS:
        raise SpiderProtocolError('不允许调用未知 Python Spider 方法 %s' % operation)
    source = invocation.get('script')
    if not isinstance(source, str) or not source:
        raise SpiderProtocolError('Spider 脚本为空')
    module = load(source, invocation.get('scriptName') or 'spider.py', guest_builtins)
    instance = create(module, invocation.get('ext') or '')
    result = call(instance, operation, invocation.get('args') or {})
    encoded = json.dumps(result, ensure_ascii=False, default=_json_default)
    if 'NaN' in encoded or 'Infinity' in encoded:
        raise SpiderProtocolError('Spider 返回了非法数值')
    limit = int(invocation['limits']['maxResultBytes'])
    if len(encoded.encode('utf-8')) > limit:
        raise UnsupportedFeature('Spider 返回结果超过大小限制')
    return encoded
