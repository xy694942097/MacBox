"""Host-controlled ``lxml`` compatibility layer.

``lxml.etree`` and ``lxml.html`` map onto :mod:`macbox_py.htmltree`. Only the
HTML parsing and element API are provided; DTD loading, XSLT, schema
validation and anything else that would read local files are absent.
"""
import importlib.machinery
import sys
import types

from .htmltree import Element, fromstring, tostring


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


class _ElementTree:
    """The tiny part of ``etree.ElementTree`` scripts use."""

    def __init__(self, root):
        self._root = root

    def getroot(self):
        return self._root

    def xpath(self, expression):
        return self._root.document().xpath(expression)

    def find(self, path):
        return self._root.find(path)

    def findall(self, path):
        return self._root.findall(path)

    def iter(self, tag=None):
        return self._root.iter(tag)


def _html(markup, **_kwargs):
    return fromstring(markup)


def install():
    lxml = _module('lxml', package=True)
    lxml.__doc__ = 'MacBox 沙箱内的受限 lxml 兼容层。'
    etree = _module('lxml.etree')
    etree.HTML = _html
    etree.XML = _html
    etree.fromstring = _html
    etree.tostring = tostring
    etree.Element = Element
    etree.ElementTree = _ElementTree
    html = _module('lxml.html')
    html.fromstring = _html
    html.HTML = _html
    html.tostring = tostring
    html.Element = Element
    return lxml
