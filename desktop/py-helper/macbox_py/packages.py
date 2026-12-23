"""Third-party packages that ship with the helper.

Spider scripts are written against the real lxml, PyQuery and BeautifulSoup,
so the helper loads those packages whenever the bundle for the running
interpreter is installed under ``py-helper/vendor/<cache tag>`` (see
``scripts/build-py-helper.mjs``). The compatibility shims in this directory
are the fallback for interpreters without a bundle.

``Crypto`` has no bundle: pycryptodome needs ``ctypes`` to load its C code,
which the sandbox refuses. Its shim stays.
"""
import importlib
import os
import sys

# Top-level names the bundle provides. hostapi installs a shim only for the
# names that are missing here.
BUNDLED = ('lxml', 'pyquery', 'bs4')

# Imported eagerly: once the sandbox is sealed a late import would run under
# the restricted builtins and the audit hook.
MODULES = ('lxml.etree', 'lxml.html', 'lxml.cssselect', 'cssselect', 'soupsieve', 'pyquery', 'bs4')

# Standard library modules the bundled packages import, which the sandbox
# does not allow on its own. The last two are helper modules that lxml's
# Cython code registers under names of its own.
EXTRA_MODULES = (
    'ast', 'atexit', 'dis', 'inspect', 'logging', 'opcode', 'token', 'tokenize', 'weakref',
    '_cython_3_2_9amsendbackport', 'cython_runtime',
)
EXTRA_PACKAGE_ROOTS = ('cssselect', 'soupsieve')


def bundle_dir():
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        'vendor', sys.implementation.cache_tag)


def _unload(directory):
    if directory in sys.path:
        sys.path.remove(directory)
    for name, module in list(sys.modules.items()):
        path = getattr(module, '__file__', None)
        if isinstance(path, str) and path.startswith(directory + os.sep):
            del sys.modules[name]
        elif name == 'cython_runtime' or name.startswith('_cython_'):
            del sys.modules[name]


def load(mode):
    """Import the bundle and return its directory, or None when shims apply.

    ``mode`` is 'auto' (the bundle when it is installed), 'bundled' (the
    bundle is required) or 'shim' (never load the bundle).
    """
    if mode == 'shim':
        return None
    directory = bundle_dir()
    if not os.path.isdir(directory):
        if mode == 'bundled':
            raise ImportError('未安装适用于 %s 的 Python Spider 第三方包：%s'
                              % (sys.implementation.cache_tag, directory))
        return None
    sys.path.insert(0, directory)
    try:
        for name in MODULES:
            importlib.import_module(name)
    except BaseException:
        _unload(directory)
        if mode == 'bundled':
            raise
        return None
    return directory
