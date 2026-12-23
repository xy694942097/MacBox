"""In-process restrictions for untrusted Python Spider code.

Layers, from the outside in:

1. the host starts this helper under the macOS ``sandbox-exec`` deny-default
   profile (no file writes, no network, no process creation);
2. this module pre-imports the standard library modules a Spider may use,
   drops everything else from ``sys.modules`` and installs an import policy;
3. ``builtins``, ``sys`` and ``os`` are replaced by restricted versions;
4. a ``sys.addaudithook`` hook denies every remaining operation that would
   touch the filesystem, the network, processes or the interpreter internals.

The audit hook is the real boundary of the in-process layer, so it must not
depend on anything a guest can reach or change. Its policy lives in its own
default arguments: a frame object exposes globals, locals and the code object
but never the function object, and the function object is stored nowhere. A
guest that walks tracebacks therefore cannot weaken the policy.

Known limits of the in-process layer (the OS profile covers them on macOS):
CPython offers no way to hide module globals, so a guest can reach the real
``os``/``sys`` through attribute tricks; every operation that matters is still
audited, but a few ``os`` calls that raise no audit event (``stat``, ``pipe``)
remain possible. The bundled lxml reads files and URLs from its own C code
(libxml2), which raises no audit event either. See README.md.
"""
import builtins
import importlib
import importlib.machinery
import importlib.util
import os
import posixpath
import resource
import sys
import types

ALLOWED_MODULES = frozenset((
    '__future__', '_abc', '_bisect', '_blake2', '_bz2', '_codecs', '_collections',
    '_collections_abc', '_datetime', '_decimal', '_functools', '_hashlib', '_heapq',
    '_imp', '_io', '_json', '_locale', '_lzma', '_md5', '_operator', '_random',
    '_sha1', '_sha256', '_sha3', '_sha512', '_signal', '_stat', '_strptime',
    '_struct', '_thread', '_typing', '_warnings', '_weakref', '_zlib', 'abc',
    'array', 'base64', 'binascii', 'bisect', 'builtins', 'bz2', 'codecs',
    'collections', 'concurrent', 'concurrent.futures', 'contextlib', 'copy',
    'datetime', 'decimal', 'difflib', 'encodings', 'enum', 'errno', 'fractions',
    'functools', 'genericpath', 'gzip', 'hashlib', 'heapq', 'hmac', 'html',
    'http', 'http.cookiejar', 'importlib', 'importlib.abc', 'importlib.machinery',
    'importlib.util', 'io', 'ipaddress', 'itertools', 'json', 'keyword', 'linecache',
    'lzma', 'marshal', 'math', 'numbers', 'operator', 'posix', 'posixpath', 'random',
    're', 'stat', 'string', 'struct', 'sys', 'textwrap', 'threading', 'time',
    'traceback', 'types', 'typing', 'unicodedata', 'urllib', 'uuid', 'warnings',
    'zlib',
))

# Package roots whose submodules are all allowed. The Spider-facing names are
# host-controlled shims installed before sealing.
ALLOWED_PACKAGE_ROOTS = frozenset((
    'Crypto', 'base', 'bs4', 'collections', 'com', 'concurrent', 'encodings',
    'html', 'importlib', 'lxml', 'macbox_py', 'pyquery', 'requests', 'urllib', 'urllib3',
))

INTERNAL_MODULES = frozenset(('__main__',))

# Audit-event namespaces that are never legitimate for Spider code.
DENIED_AUDIT_PREFIXES = (
    'os.', 'subprocess.', 'socket.', 'ctypes.', 'shutil.', 'glob.', 'tempfile.',
    'ftplib.', 'smtplib.', 'telnetlib.', 'poplib.', 'imaplib.', 'nntplib.',
    'webbrowser.', 'sqlite3.', 'syslog.', 'pty.', 'mmap.', 'pickle.',
    'multiprocessing.', 'asyncio.', 'fcntl.', 'resource.', 'pwd.', 'grp.', 'spwd.',
    'crypt.', 'nis.', 'curses.', 'tkinter.', 'venv.', 'ensurepip.', 'pip.',
    'distutils.', 'setuptools.', 'pkg_resources.', 'code.', 'pdb.', 'bdb.',
    'doctest.', 'unittest.', 'logging.', 'getpass.', 'filecmp.', 'fileinput.',
    'platform.', 'sysconfig.', 'antigravity.',
)

DENIED_AUDIT_EVENTS = (
    'sys.addaudithook', 'sys.settrace', 'sys.setprofile', 'builtins.input',
    'code.__new__', 'code.interact', 'syslog.open',
)

REMOVED_BUILTINS = frozenset((
    'open', 'exec', 'eval', 'compile', 'input', 'breakpoint', 'help', 'exit',
    'quit', 'copyright', 'credits', 'license', '__loader__', '__package__',
    '__spec__',
))


def module_allowed(name, modules=ALLOWED_MODULES, roots=ALLOWED_PACKAGE_ROOTS):
    return name in modules or name.partition('.')[0] in roots


def apply_resource_limits(limits):
    """Best-effort hard limits. macOS refuses to lower RLIMIT_AS/DATA/RSS, so
    memory is enforced by the helper's own checks and the host RSS watchdog."""
    def lower(what, value):
        try:
            soft, hard = resource.getrlimit(what)
            if hard != resource.RLIM_INFINITY:
                value = min(value, hard)
            resource.setrlimit(what, (value, hard))
        except (ValueError, OSError):
            pass

    lower(resource.RLIMIT_FSIZE, 0)
    lower(resource.RLIMIT_CORE, 0)
    lower(resource.RLIMIT_NPROC, 0)
    lower(resource.RLIMIT_CPU, max(1, int(limits['operationTimeoutMs'] / 1000) + 5))
    if sys.platform != 'darwin':
        lower(resource.RLIMIT_AS, int(limits['maxMemoryBytes']) * 2)


def preimport_allowed_modules():
    for name in sorted(ALLOWED_MODULES):
        try:
            importlib.import_module(name)
        except Exception:
            # A name that does not exist on this interpreter version is simply
            # unavailable to the guest as well.
            pass


class _ImportPolicyFinder:
    """First entry on sys.meta_path: refuses names outside the allow-list with
    ImportError so the usual ``try: import x except ImportError`` fallbacks in
    Spider scripts keep working.

    This is the early gate; the audit hook holds its own copy of the
    allow-list and is the boundary, so replacing the attributes here changes
    nothing.
    """

    def __init__(self, modules, roots):
        self._modules = modules
        self._roots = roots

    def find_spec(self, fullname, path=None, target=None):
        if not module_allowed(fullname, self._modules, self._roots):
            raise ImportError('MacBox 沙箱不允许导入模块 %s' % fullname)
        return None

    def find_module(self, fullname, path=None):
        if not module_allowed(fullname, self._modules, self._roots):
            raise ImportError('MacBox 沙箱不允许导入模块 %s' % fullname)
        return None


def _denied_open(*_args, **_kwargs):
    raise PermissionError('MacBox 沙箱禁止 Spider 读写本地文件')


def _denied_filesystem(*_args, **_kwargs):
    raise PermissionError('MacBox 沙箱禁止 Spider 访问本地文件系统')


class _FrozenPath(list):
    """sys.path for the guest: readable, but changes have no effect."""

    def append(self, value):
        pass

    def insert(self, index, value):
        pass

    def extend(self, values):
        pass

    def remove(self, value):
        pass

    def pop(self, index=-1):
        return None

    def clear(self):
        pass

    def sort(self, *args, **kwargs):
        pass

    def reverse(self):
        pass

    def __setitem__(self, index, value):
        pass

    def __delitem__(self, index):
        pass

    def __iadd__(self, values):
        return self


class _EmptyEnviron(dict):
    def __setitem__(self, key, value):
        raise PermissionError('MacBox 沙箱禁止修改环境变量')

    def __delitem__(self, key):
        raise PermissionError('MacBox 沙箱禁止修改环境变量')

    def pop(self, key, *default):
        raise PermissionError('MacBox 沙箱禁止修改环境变量')

    def clear(self):
        raise PermissionError('MacBox 沙箱禁止修改环境变量')

    def update(self, *args, **kwargs):
        raise PermissionError('MacBox 沙箱禁止修改环境变量')


def make_os_shim(real_os, cwd):
    """A tiny ``os`` for scripts that only need path strings and randomness."""
    module = types.ModuleType('os')
    module.__doc__ = 'MacBox 沙箱内的受限 os：只保留纯字符串路径函数与随机数。'
    path = types.ModuleType('os.path')
    path.__doc__ = module.__doc__
    for name in ('join', 'split', 'splitext', 'splitdrive', 'basename', 'dirname',
                 'normpath', 'isabs', 'commonprefix'):
        setattr(path, name, getattr(posixpath, name))
    path.abspath = lambda value: value if posixpath.isabs(value) else posixpath.normpath(cwd + '/' + value)
    path.expanduser = lambda value: cwd + value[1:] if value.startswith('~') else value
    path.expandvars = lambda value: value
    for name in ('exists', 'lexists', 'isfile', 'isdir', 'islink', 'getsize',
                 'getmtime', 'getctime', 'getatime', 'realpath', 'samefile'):
        setattr(path, name, _denied_filesystem)
    path.sep = '/'
    path.altsep = None
    path.extsep = '.'
    path.curdir = '.'
    path.pardir = '..'
    path.pathsep = ':'
    path.defpath = '/usr/bin:/bin'
    module.path = path
    module.urandom = real_os.urandom
    module.fspath = real_os.fspath
    module.getcwd = lambda: cwd
    module.getenv = lambda key, default=None: default
    module.environ = _EmptyEnviron()
    module.sep = '/'
    module.linesep = '\n'
    module.curdir = '.'
    module.pardir = '..'
    module.extsep = '.'
    module.altsep = None
    module.name = 'posix'
    module.devnull = '/dev/null'
    return module


def make_sys_shim(real_sys):
    module = types.ModuleType('sys')
    module.__doc__ = 'MacBox 沙箱内的受限 sys。'
    module.path = _FrozenPath(real_sys.path)
    module.modules = dict(real_sys.modules)
    module.argv = ['spider.py']
    for name in ('version', 'version_info', 'hexversion', 'api_version', 'maxsize',
                 'maxunicode', 'byteorder', 'platform', 'copyright', 'prefix',
                 'base_prefix', 'exec_prefix', 'base_exec_prefix', 'flags',
                 'float_info', 'int_info', 'hash_info', 'builtin_module_names',
                 'warnoptions', 'dont_write_bytecode', 'getsizeof', 'exc_info',
                 'getdefaultencoding', 'getfilesystemencoding',
                 'getrecursionlimit', 'intern'):
        setattr(module, name, getattr(real_sys, name))
    module.executable = 'python3'
    module.stdin = None
    module.stdout = real_sys.stdout
    module.stderr = real_sys.stderr
    return module


def make_guest_builtins():
    table = {}
    for name in dir(builtins):
        if name.startswith('_') or name in REMOVED_BUILTINS:
            continue
        table[name] = getattr(builtins, name)
    table['open'] = _denied_open
    table['__build_class__'] = builtins.__build_class__
    table['__import__'] = builtins.__import__
    table['__debug__'] = builtins.__debug__
    table['__doc__'] = None
    table['__name__'] = 'builtins'
    return table


def read_roots():
    """Directories whose files may still be opened after sealing: the standard
    library and the interpreter's own files, nothing else."""
    roots = set()
    for entry in sys.path:
        if entry and os.path.isabs(entry):
            roots.add(os.path.realpath(entry))
    for key in ('stdlib', 'platstdlib'):
        try:
            import sysconfig
            roots.add(os.path.realpath(sysconfig.get_paths()[key]))
        except Exception:
            pass
    roots.add(os.path.realpath(sys.prefix))
    roots.add(os.path.realpath(sys.base_prefix))
    roots.add(os.path.dirname(os.path.realpath(sys.executable)))
    roots.update(('/System', '/usr', '/'))
    return tuple(sorted(roots))


def install_audit_hook(open_roots, modules=ALLOWED_MODULES, roots=ALLOWED_PACKAGE_ROOTS):
    allowed_modules = modules
    allowed_roots = roots
    denied_prefixes = DENIED_AUDIT_PREFIXES
    denied_events = DENIED_AUDIT_EVENTS
    readable_roots = tuple(open_roots)

    def hook(event, args,
             _allowed_modules=allowed_modules,
             _allowed_roots=allowed_roots,
             _denied_prefixes=denied_prefixes,
             _denied_events=denied_events,
             _roots=readable_roots,
             _deny=PermissionError,
             _import_error=ImportError,
             _isinstance=isinstance,
             _int=int,
             _bytes=bytes,
             _fspath=os.fspath,
             _normpath=posixpath.normpath,
             _isabs=posixpath.isabs):
        if event == 'open':
            path = args[0]
            mode = args[1]
            flags = args[2]
            if not _isinstance(path, (str, _bytes)):
                try:
                    path = _fspath(path)
                except Exception:
                    raise _deny('MacBox 沙箱禁止访问本地文件')
            if _isinstance(path, _bytes):
                path = path.decode('utf-8', 'surrogateescape')
            if not _isinstance(path, str) or not _isabs(path):
                raise _deny('MacBox 沙箱禁止访问本地文件')
            if _isinstance(mode, str) and ('w' in mode or 'a' in mode or 'x' in mode or '+' in mode):
                raise _deny('MacBox 沙箱禁止写入本地文件')
            if _isinstance(flags, _int) and (flags & 3) != 0:
                raise _deny('MacBox 沙箱禁止写入本地文件')
            normalized = _normpath(path)
            for root in _roots:
                if normalized == root or normalized.startswith(root + '/'):
                    return
            raise _deny('MacBox 沙箱禁止读取本地文件：' + path[:200])
        if event == 'import':
            name = args[0]
            if name in _allowed_modules or name.partition('.')[0] in _allowed_roots:
                return
            raise _import_error('MacBox 沙箱不允许导入模块 ' + str(name))
        if event in _denied_events:
            raise _deny('MacBox 沙箱禁止调用 ' + event)
        for prefix in _denied_prefixes:
            if event.startswith(prefix):
                raise _deny('MacBox 沙箱禁止调用 ' + event)

    sys.addaudithook(hook)


def seal(limits, cwd, open_roots, extra_modules=(), extra_package_roots=()):
    """Close the sandbox around the guest. Call once, right before loading
    the Spider source. ``open_roots`` must be computed before sealing; the
    extra module names are the ones the bundled third-party packages need.
    Returns the builtins table for the guest module."""
    allowed_modules = ALLOWED_MODULES.union(extra_modules)
    allowed_roots = ALLOWED_PACKAGE_ROOTS.union(extra_package_roots)
    apply_resource_limits(limits)
    preimport_allowed_modules()
    sys.meta_path.insert(0, _ImportPolicyFinder(allowed_modules, allowed_roots))
    for name in list(sys.modules):
        if name in INTERNAL_MODULES or module_allowed(name, allowed_modules, allowed_roots):
            continue
        del sys.modules[name]
    guest_builtins = make_guest_builtins()
    sys.modules['os'] = make_os_shim(os, cwd)
    sys.modules['sys'] = make_sys_shim(sys)
    install_audit_hook(open_roots, allowed_modules, allowed_roots)
    return guest_builtins
