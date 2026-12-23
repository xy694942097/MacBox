"""Host-controlled ``pyquery`` compatibility layer.

``PyQuery`` wraps the same tree as the lxml and bs4 shims and provides the
jQuery-like calls the sampled Spider scripts use: selecting with a CSS subset,
``items``/``eq``/``find``, ``text``/``attr``/``html``, simple traversal and a
few mutations (``remove``, ``append``, class helpers). It is a compatibility
layer, not a full PyQuery.

The observable behaviour follows the real PyQuery package, which is a list of
nodes: indexing, slicing, ``in`` and ``index`` are the list's, ``map`` drops
``None`` results, ``html`` escapes the element's own text, and so on. The test
fixture runs a fixed probe whose expected values come from the real package,
so a drift shows up as a failing test. Methods that are not provided raise
``AttributeError``, exactly as a missing method would.
"""
import importlib.machinery
import re
import sys
import types

from .bs4_shim import _select
from .htmltree import Element, decode_html, fromstring, tostring

_NO_VALUE = object()
_SPACE = re.compile(r'[ \t\f\u200b\n\r]+')

# PyQuery puts a line break where an inline element ends or a ``<br>`` starts.
INLINE_TAGS = frozenset((
    'a', 'abbr', 'acronym', 'b', 'bdo', 'big', 'br', 'button', 'cite', 'code',
    'dfn', 'em', 'i', 'img', 'input', 'kbd', 'label', 'map', 'object', 'q',
    'samp', 'script', 'select', 'small', 'span', 'strong', 'sub', 'sup',
    'textarea', 'time', 'tt', 'var',
))
# Markers for the two kinds of line break; they are not strings.
_BLOCK = object()
_BR = object()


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


def _escape(text):
    """Escape text for HTML, as ``html.escape(text, quote=False)`` does."""
    return text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def _text_parts(node):
    """The text pieces of ``node`` in document order, with block markers between them."""
    parts = []
    if node.tag == 'br':
        parts.append(_BR)
    elif node.tag not in INLINE_TAGS:
        parts.append(_BLOCK)
    if node.text:
        parts.append(node.text)
    for child in node._children:
        parts.extend(_text_parts(child))
        if child.tail:
            parts.append(child.tail)
    if node.tag not in INLINE_TAGS and node.tag != 'br':
        parts.append(_BLOCK)
    return parts


def _merge_whitespace(parts):
    """Clean every run of text between markers; runs that are blank disappear."""
    output = []
    run = []

    def flush():
        piece = _SPACE.sub(' ', ''.join(run)).strip()
        if piece:
            output.append(piece)
        run.clear()

    for part in parts:
        if isinstance(part, str):
            run.append(part)
        else:
            flush()
            output.append(part)
    flush()
    return output


def _node_text(node, squash_space=True):
    """The text of ``node`` the way PyQuery reports it.

    Text on either side of a block-level element or a ``<br>`` is separated
    by a newline. With ``squash_space`` every run of HTML whitespace inside a
    piece becomes one space, pieces are stripped, and repeated block markers
    collapse into a single newline; without it the text is left as written.
    """
    if node.tag == 'textarea':
        return _inner_html(node, escape=False)
    parts = _text_parts(node)
    if squash_space:
        parts = _merge_whitespace(parts)
    kept = []
    for part in parts:
        if squash_space and part is _BLOCK and kept and kept[-1] is _BLOCK:
            continue
        kept.append(part)
    while kept and not isinstance(kept[0], str):
        kept.pop(0)
    while kept and not isinstance(kept[-1], str):
        kept.pop()
    text = ''.join(part if isinstance(part, str) else '\n' for part in kept)
    return text.strip() if squash_space else text


def _inner_html(element, escape=True):
    """The markup inside ``element``: its own text plus every child with its tail."""
    text = element.text or ''
    parts = [_escape(text) if escape else text]
    for child in element._children:
        parts.append(tostring(child))
    return ''.join(parts)


def _clone(element):
    copy = Element(element.tag, dict(element.attrib))
    copy.text = element.text
    copy.tail = element.tail
    for child in element._children:
        copy.append(_clone(child))
    return copy


def _outer_html(element):
    """``element`` and its content, without the text that follows it."""
    copy = _clone(element)
    copy.tail = None
    return tostring(copy)


def _unique(nodes):
    seen = set()
    result = []
    for node in nodes:
        if id(node) not in seen:
            seen.add(id(node))
            result.append(node)
    return result


def _matches_selector(node, selector):
    """True when ``node`` itself matches ``selector`` in its whole document."""
    if selector is None:
        return True
    return any(candidate is node for candidate in _select(node.document(), selector))


def _filter(nodes, selector):
    """The nodes that match ``selector`` themselves; ``None`` keeps them all."""
    unique = _unique(nodes)
    if selector is None:
        return unique
    return [node for node in unique if _matches_selector(node, selector)]


def _siblings(node):
    parent = node._parent
    return [] if parent is None else [child for child in parent._children if child is not node]


def _after(node):
    """Elements that follow ``node`` under the same parent, nearest first."""
    parent = node._parent
    if parent is None:
        return []
    return parent._children[parent._children.index(node) + 1:]


def _before(node):
    """Elements that precede ``node`` under the same parent, farthest first."""
    parent = node._parent
    if parent is None:
        return []
    return parent._children[:parent._children.index(node)]


def _ancestors(node):
    """The ancestors of ``node``, nearest first."""
    result = []
    current = node._parent
    while current is not None:
        result.append(current)
        current = current._parent
    return result


def _detach(node):
    """Remove ``node`` from its parent; the text that followed it stays in place."""
    parent = node._parent
    if parent is None:
        return
    if node.tail:
        previous = node.getprevious()
        if previous is None:
            parent.text = (parent.text or '') + node.tail
        else:
            previous.tail = (previous.tail or '') + node.tail
    parent.remove(node)


def _move(node):
    """Take ``node`` out of its current parent; its tail text goes with it."""
    if node._parent is not None:
        node._parent.remove(node)


def _call(callback, index, node):
    """Call a callback with as many of ``(index, node)`` as it accepts."""
    code = getattr(callback, '__code__', None)
    count = code.co_argcount if code is not None else 2
    return callback(*(index, node)[:count])


def _fragment(content):
    """``content`` as ``(leading text, nodes)`` for ``append`` and ``prepend``.

    Markup is parsed inside a container so that several top-level nodes and
    the text around them survive; a node or a selection is taken as it is.
    """
    if isinstance(content, str):
        html = fromstring('<root>' + content + '</root>')
        container = next((child for child in html._children if child.tag == 'root'), None)
        if container is None:
            return '', []
        return container.text or '', list(container._children)
    if isinstance(content, PyQuery):
        return '', list(content)
    if isinstance(content, Element):
        return '', [content]
    raise TypeError('Value must be string, PyQuery or Element. Got %r' % (content,))


class PyQuery(list):
    """A selection of nodes with jQuery-like accessors."""

    _KEYWORDS = {'class_': 'class', 'for_': 'for'}

    def __init__(self, content=None, url=None, headers=None, **_kwargs):
        list.__init__(self, self._parse(content, url, headers))

    @staticmethod
    def _parse(content, url, headers):
        """The nodes for ``content``: markup, a node, a selection or a list."""
        if content is None and url is not None:
            import requests  # the host-controlled shim: the request goes through the bridge
            content = requests.get(url, headers=headers or {}).text
        if content is None:
            return []
        if isinstance(content, PyQuery):
            return list(content)
        if isinstance(content, Element):
            return [content]
        if isinstance(content, (list, tuple)):
            return list(content)
        if hasattr(content, 'text') and not isinstance(content, (str, bytes, bytearray)):
            content = content.text
        if isinstance(content, (bytes, bytearray)):
            content = decode_html(content)
        if not isinstance(content, str):
            raise TypeError('PyQuery 不支持的内容类型：%s' % type(content).__name__)
        return [fromstring(content)]

    def __repr__(self):
        names = []
        for node in self:
            if not isinstance(node, Element):
                names.append(repr(node))
                continue
            ident = '#' + node.attrib['id'] if node.attrib.get('id') else ''
            classes = ''.join('.' + name for name in (node.attrib.get('class') or '').split())
            names.append('<%s%s%s>' % (node.tag or 'html', ident, classes))
        return '[%s]' % ', '.join(names)

    def __str__(self):
        parts = []
        for position, node in enumerate(self):
            if isinstance(node, str):
                parts.append(node)
                continue
            following = self[position + 1] if position + 1 < len(self) else None
            # A text node right after an element is that element's tail text, listed once already.
            listed = isinstance(following, str) and following == node.tail
            parts.append(_outer_html(node) if listed else tostring(node))
        return ''.join(parts)

    def __call__(self, selector):
        return PyQuery(_unique([node for root in self for node in _select(root, selector)]))

    def items(self, selector=None):
        for node in (self(selector) if selector else self):
            yield PyQuery(node)

    @property
    def length(self):
        return len(self)

    def size(self):
        return len(self)

    # -- text and attributes ------------------------------------------------

    def text(self, value=_NO_VALUE, squash_space=True, **_kwargs):
        if value is not _NO_VALUE:
            if not isinstance(value, str):
                raise TypeError('文本必须是字符串：%r' % (value,))
            for node in self:
                for child in list(node._children):
                    node.remove(child)
                node.text = value
            return self
        return ' '.join(_node_text(node, squash_space) for node in self)

    def attr(self, *args, **kwargs):
        """Read the first node's attribute, or write attributes on every node.

        ``attr('href')`` reads; ``attr('href', value)``, ``attr(href=value)``
        and ``attr({'href': value})`` write, and a value of ``None`` removes
        the attribute. ``class_`` and ``for_`` stand for ``class`` and ``for``.
        """
        if len(args) == 1 and isinstance(args[0], dict):
            values = dict(args[0])
        elif len(args) == 1 and not kwargs:
            if not self:
                return None
            value = self[0].attrib.get(self._KEYWORDS.get(args[0], args[0]))
            return args[0] if value == '' else value
        elif len(args) == 2 and not kwargs:
            values = {args[0]: args[1]}
        elif kwargs and not args:
            values = dict(kwargs)
        else:
            raise ValueError('Invalid arguments %r %r' % (args, kwargs))
        if not self:
            return None
        for name, value in values.items():
            name = self._KEYWORDS.get(name, name)
            for node in self:
                if value is None:
                    node.attrib.pop(name, None)
                elif isinstance(value, str):
                    node.attrib[name] = value
                else:
                    raise TypeError('属性值必须是字符串：%r' % (value,))
        return self

    def remove_attr(self, name):
        for node in self:
            node.attrib.pop(name, None)
        return self

    def val(self, value=_NO_VALUE):
        """Read the first node's value, or write the value of every node."""
        if value is not _NO_VALUE:
            for node in self:
                self._set_val(node, value)
            return self
        if not self:
            return None
        return self._get_val(self[0])

    @staticmethod
    def _option_value(option):
        value = option.attrib.get('value')
        return _node_text(option) if value is None else value

    def _get_val(self, node):
        if node.tag == 'textarea':
            return _inner_html(node, escape=False)
        if node.tag == 'select':
            options = _select(node, 'option')
            selected = [option for option in options if 'selected' in option.attrib]
            if 'multiple' in node.attrib:
                return [self._option_value(option) for option in selected]
            if selected:
                return self._option_value(selected[-1])
            return self._option_value(options[0]) if options else None
        value = node.attrib.get('value')
        if node.tag == 'input':
            if value is None and (node.attrib.get('type') or '').lower() in ('checkbox', 'radio'):
                return 'on'
            return value.replace('\n', '') if value else ''
        return value or ''

    @staticmethod
    def _set_val(node, value):
        if node.tag == 'select':
            wanted = list(value) if isinstance(value, list) else [value]
            for option in _select(node, 'option'):
                if option.attrib.get('value') in wanted:
                    option.attrib['selected'] = 'selected'
                    if 'multiple' not in node.attrib:
                        wanted = []
                else:
                    option.attrib.pop('selected', None)
        elif node.tag == 'textarea':
            for child in list(node._children):
                node.remove(child)
            node.text = value
        else:
            node.attrib['value'] = value

    def html(self, value=_NO_VALUE, **kwargs):
        """The markup inside the first node, or new markup for every node."""
        if value is not _NO_VALUE:
            for node in self:
                self._set_content(node, value)
            return self
        if not self:
            return None
        return _inner_html(self[0], escape=kwargs.get('escape', True))

    def outer_html(self):
        return _outer_html(self[0]) if self else None

    def contents(self):
        """The child nodes of every node, text included, in document order."""
        nodes = []
        for root in self:
            if root.text:
                nodes.append(root.text)
            for child in root._children:
                nodes.append(child)
                if child.tail:
                    nodes.append(child.tail)
        return PyQuery(nodes)

    # -- traversal ----------------------------------------------------------

    def find(self, selector):
        return self(selector)

    def eq(self, index):
        try:
            return PyQuery(self[index])
        except IndexError:
            return PyQuery()

    def filter(self, selector):
        return PyQuery(_filter(self, selector))

    def not_(self, selector):
        excluded = {id(node) for node in _filter(self, selector)}
        return PyQuery([node for node in self if id(node) not in excluded])

    def is_(self, selector):
        return bool(_filter(self, selector))

    def children(self, selector=None):
        return PyQuery(_filter([child for root in self for child in root._children], selector))

    def parent(self, selector=None):
        return PyQuery(_filter([root._parent for root in self if root._parent is not None], selector))

    def parents(self, selector=None):
        # PyQuery lists ancestors from the document root down.
        nodes = [node for root in self for node in reversed(_ancestors(root))]
        return PyQuery(_filter(nodes, selector))

    def closest(self, selector=None):
        found = []
        for root in self:
            for node in [root] + _ancestors(root):
                if _matches_selector(node, selector):
                    found.append(node)
                    break
        return PyQuery(found)

    def siblings(self, selector=None):
        # PyQuery lists the preceding siblings nearest first, then the following ones.
        before = [node for root in self for node in reversed(_before(root))]
        after = [node for root in self for node in _after(root)]
        return PyQuery(_filter(before + after, selector))

    def next(self, selector=None):
        return PyQuery(_filter([root.getnext() for root in self if root.getnext() is not None], selector))

    def prev(self, selector=None):
        return PyQuery(_filter([root.getprevious() for root in self if root.getprevious() is not None], selector))

    def next_all(self, selector=None):
        return PyQuery(_filter([node for root in self for node in _after(root)], selector))

    def prev_all(self, selector=None):
        # PyQuery lists preceding siblings in document order, last root first.
        nodes = [node for root in reversed(self) for node in _before(root)]
        return PyQuery(_filter(nodes, selector))

    def clone(self):
        return PyQuery([_clone(node) for node in self])

    # -- mutation -----------------------------------------------------------

    def has_class(self, name):
        return any(name in (node.attrib.get('class') or '').split() for node in self)

    def add_class(self, name):
        for node in self:
            classes = (node.attrib.get('class') or '').split()
            if name not in classes:
                classes.append(name)
                node.attrib['class'] = ' '.join(classes)
        return self

    def remove_class(self, name):
        for node in self:
            classes = [item for item in (node.attrib.get('class') or '').split() if item != name]
            node.attrib['class'] = ' '.join(classes)
        return self

    def toggle_class(self, name):
        for node in self:
            classes = (node.attrib.get('class') or '').split()
            if name in classes:
                classes.remove(name)
            else:
                classes.append(name)
            node.attrib['class'] = ' '.join(classes)
        return self

    def remove(self, expr=_NO_VALUE):
        """Detach every node, or with ``expr`` every node that matches it."""
        for root in self:
            if expr is _NO_VALUE:
                _detach(root)
                continue
            matches = ([root] if _matches_selector(root, expr) else []) + _select(root, expr)
            for node in matches:
                _detach(node)
        return self

    def append(self, content):
        return self._insert(content, at_start=False)

    def prepend(self, content):
        return self._insert(content, at_start=True)

    def each(self, callback):
        for index, node in enumerate(self):
            if _call(callback, index, node) is False:
                break
        return self

    def map(self, callback):
        results = []
        for index, node in enumerate(self):
            result = _call(callback, index, node)
            if isinstance(result, list):
                results.extend(result)
            elif result is not None:
                results.append(result)
        return PyQuery(results)

    def _insert(self, content, at_start):
        leading, nodes = _fragment(content)
        for position, node in enumerate(self):
            # The same node cannot live in two parents, so later roots get copies.
            items = nodes if position == 0 else [_clone(item) for item in nodes]
            for item in items:
                _move(item)
            if at_start:
                self._prepend_to(node, leading, items)
            else:
                self._append_to(node, leading, items)
        return self

    @staticmethod
    def _append_to(node, leading, items):
        """Add the text before the items to the end of ``node``, then the items."""
        if node._children:
            last = node._children[-1]
            last.tail = (last.tail or '') + leading
        else:
            node.text = (node.text or '') + leading
        for item in items:
            node.append(item)

    @staticmethod
    def _prepend_to(node, leading, items):
        """Put the items at the start of ``node``; the old text follows them."""
        text = node.text or ''
        if items:
            items[-1].tail = text
            node.text = leading
            node._children[0:0] = items
            for item in items:
                item._parent = node
        else:
            node.text = leading + text

    @staticmethod
    def _set_content(node, value):
        if isinstance(value, PyQuery):
            value = str(value)
        elif not isinstance(value, str):
            if value:
                raise ValueError(type(value))
            value = ''
        for child in list(node._children):
            node.remove(child)
        leading, items = _fragment(value)
        node.text = leading
        for item in items:
            _move(item)
            node.append(item)


def install():
    module = _module('pyquery')
    module.__doc__ = 'MacBox 沙箱内的受限 PyQuery 兼容层。'
    module.PyQuery = PyQuery
    return module
