"""Host-controlled ``bs4`` compatibility layer.

``BeautifulSoup`` wraps the same tree as the lxml shim and supports the calls
the sampled Spider scripts use: ``find``/``find_all`` with ``class_``/``id``
and attribute filters, ``select``/``select_one`` with a CSS subset, ``text``
and attribute access. It is a compatibility layer, not a full BeautifulSoup.
"""
import importlib.machinery
import re
import sys
import types

from .htmltree import Element, fromstring, tostring

_ATTRIBUTE_RE = re.compile(r'^\[\s*([A-Za-z_:][-\w:.]*)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|\'([^\']*)\'|([^\]\s]*))\s*)?\]$')
_COMPOUND_RE = re.compile(r'([A-Za-z][\w-]*|\*)?((?:[.#][\w-]+|\[[^\]]*\])*)$')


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


def _attribute_matches(name, actual, wanted):
    if actual is None:
        return False
    if hasattr(wanted, 'search'):
        return bool(wanted.search(actual))
    if callable(wanted):
        return bool(wanted(actual))
    if name == 'class':
        return wanted in actual.split()
    return actual == wanted


def _matches(node, name, attrs, kwargs):
    if name is not None and not _name_matches(node, name):
        return False
    merged = dict(attrs or {})
    merged.update(kwargs)
    for key, wanted in merged.items():
        if key == 'class_':
            key = 'class'
        if key == 'text':
            key = 'string'
        if key == 'string':
            if node.text_content() != wanted and not (hasattr(wanted, 'search') and wanted.search(node.text_content())):
                return False
            continue
        if not _attribute_matches(key, node.attrib.get(key), wanted):
            return False
    return True


def _name_matches(node, name):
    if callable(name) and not hasattr(name, 'search'):
        return bool(name(node.tag))
    if hasattr(name, 'search'):
        return bool(name.search(node.tag or ''))
    if isinstance(name, (list, tuple, set, frozenset)):
        return node.tag in name
    return node.tag == name


def _descendants(node):
    stack = list(reversed(node._children))
    while stack:
        current = stack.pop()
        yield current
        stack.extend(reversed(current._children))


class Tag:
    """One element of a parsed document."""

    __slots__ = ('_node',)

    def __init__(self, node):
        self._node = node

    @property
    def name(self):
        return self._node.tag

    @property
    def attrs(self):
        return self._node.attrib

    def get(self, key, default=None):
        return self._node.attrib.get(key, default)

    def __getitem__(self, key):
        return self._node.attrib[key]

    def __contains__(self, key):
        return key in self._node.attrib

    def __iter__(self):
        return iter(self._node._children)

    def __len__(self):
        return len(self._node._children)

    def __str__(self):
        return tostring(self._node)

    def __repr__(self):
        return '<%s>' % self._node.tag

    @property
    def text(self):
        return self._node.text_content()

    @property
    def string(self):
        return self._node.text

    def get_text(self, separator='', strip=False):
        parts = list(self._node.itertext())
        if strip:
            parts = [part.strip() for part in parts if part.strip()]
        return separator.join(parts)

    @property
    def contents(self):
        return [Tag(child) for child in self._node._children]

    @property
    def children(self):
        return iter(self.contents)

    @property
    def descendants(self):
        return iter([Tag(child) for child in _descendants(self._node)])

    @property
    def parent(self):
        parent = self._node._parent
        return Tag(parent) if parent is not None and parent.tag is not None else None

    @property
    def next_sibling(self):
        sibling = self._node.getnext()
        return Tag(sibling) if sibling is not None else None

    @property
    def previous_sibling(self):
        sibling = self._node.getprevious()
        return Tag(sibling) if sibling is not None else None

    def find(self, name=None, attrs=None, recursive=True, string=None, **kwargs):
        if string is not None:
            kwargs['string'] = string
        for node in self._search(recursive):
            if _matches(node, name, attrs, kwargs):
                return Tag(node)
        return None

    def find_all(self, name=None, attrs=None, recursive=True, string=None, limit=None, **kwargs):
        if string is not None:
            kwargs['string'] = string
        found = []
        for node in self._search(recursive):
            if _matches(node, name, attrs, kwargs):
                found.append(Tag(node))
                if limit is not None and len(found) >= limit:
                    break
        return found

    def _search(self, recursive):
        if recursive:
            return _descendants(self._node)
        return list(self._node._children)

    def select(self, selector):
        return [Tag(node) for node in _select(self._node, selector)]

    def select_one(self, selector):
        for node in _select(self._node, selector):
            return Tag(node)
        return None


class BeautifulSoup(Tag):
    """Parses ``markup`` and exposes it through the :class:`Tag` API."""

    __slots__ = ()

    def __init__(self, markup='', features=None, **_kwargs):
        if hasattr(markup, 'text'):
            markup = markup.text
        super().__init__(fromstring(markup))

    @property
    def name(self):
        return '[document]'


def _parse_compound(text):
    match = _COMPOUND_RE.match(text)
    if not match:
        raise ValueError('不支持的 CSS 选择器片段：%s' % text)
    tag_name = match.group(1)
    test = ('name', tag_name) if tag_name and tag_name != '*' else ('any',)
    for part in re.findall(r'[.#][\w-]+|\[[^\]]*\]', match.group(2) or ''):
        if part[0] == '.':
            test = ('class', part[1:])
        elif part[0] == '#':
            test = ('id', part[1:])
        else:
            attribute = _ATTRIBUTE_RE.match(part)
            if not attribute:
                raise ValueError('不支持的 CSS 属性选择器：%s' % part)
            test = ('attr', attribute.group(1), attribute.group(2), next(
                (value for value in attribute.group(3, 4, 5) if value is not None), ''))
    return test


def _compound_matches(node, test):
    kind = test[0]
    if kind == 'name':
        return node.tag == test[1]
    if kind == 'any':
        return True
    if kind == 'class':
        return test[1] in node.attrib.get('class', '').split()
    if kind == 'id':
        return node.attrib.get('id') == test[1]
    actual = node.attrib.get(test[1])
    if actual is None:
        return False
    operator, expected = test[2], test[3]
    if operator is None:
        return True
    if operator == '=':
        return actual == expected
    if operator == '*=':
        return expected in actual
    if operator == '^=':
        return actual.startswith(expected)
    if operator == '$=':
        return actual.endswith(expected)
    if operator == '~=':
        return expected in actual.split()
    if operator == '|=':
        return actual == expected or actual.startswith(expected + '-')
    return False


def _select(root, selector):
    results = []
    for group in selector.split(','):
        group = group.strip()
        if not group:
            continue
        tokens = re.findall(r'\s*>\s*|\s+|[^\s>]+', group)
        sequence = []
        combinator = 'descendant'
        for token in tokens:
            if not token.strip():
                continue
            if token.strip() == '>':
                combinator = 'child'
                continue
            sequence.append((combinator, _parse_compound(token.strip())))
            combinator = 'descendant'
        if not sequence:
            continue
        current = [root]
        for index, (how, test) in enumerate(sequence):
            candidates = []
            for node in current:
                pool = node._children if how == 'child' else _descendants(node)
                candidates.extend(child for child in pool if _compound_matches(child, test))
            seen = set()
            current = []
            for child in sorted(candidates, key=lambda element: element.document_key()):
                if id(child) not in seen:
                    seen.add(id(child))
                    current.append(child)
            if index == len(sequence) - 1:
                results.extend(current)
    seen = set()
    unique = []
    for node in results:
        if id(node) not in seen:
            seen.add(id(node))
            unique.append(node)
    unique.sort(key=lambda element: element.document_key())
    return unique


def install():
    bs4 = _module('bs4', package=True)
    bs4.__doc__ = 'MacBox 沙箱内的受限 BeautifulSoup 兼容层。'
    bs4.BeautifulSoup = BeautifulSoup
    bs4.Tag = Tag
    bs4.NavigableString = str
    element = _module('bs4.element')
    element.Tag = Tag
    element.NavigableString = str
    return bs4
