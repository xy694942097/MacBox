"""A small HTML tree with the ``lxml.etree`` element API that TVBox Python
Spider scripts rely on.

It is built on the standard library's ``html.parser`` and implements the few
fix-ups real pages depend on (void elements, implied end tags such as
``<li>a<li>b``). XPath support lives in :mod:`macbox_py.xpath`.
"""
from html import escape
from html.parser import HTMLParser

VOID_TAGS = frozenset((
    'area', 'base', 'basefont', 'br', 'col', 'embed', 'frame', 'hr', 'img',
    'input', 'isindex', 'keygen', 'link', 'meta', 'param', 'source', 'track',
    'wbr',
))

# start tag -> open tags it closes implicitly
IMPLIED_END_TAGS = {
    'li': ('li',),
    'p': ('p',),
    'dt': ('dt', 'dd'),
    'dd': ('dt', 'dd'),
    'option': ('option',),
    'optgroup': ('option', 'optgroup'),
    'tr': ('tr', 'td', 'th'),
    'td': ('td', 'th'),
    'th': ('td', 'th'),
    'thead': ('tr', 'td', 'th', 'thead', 'tbody', 'tfoot'),
    'tbody': ('tr', 'td', 'th', 'thead', 'tbody', 'tfoot'),
    'tfoot': ('tr', 'td', 'th', 'thead', 'tbody', 'tfoot'),
    'body': ('head',),
    'h1': ('p',), 'h2': ('p',), 'h3': ('p',), 'h4': ('p',), 'h5': ('p',), 'h6': ('p',),
    'ul': ('p',), 'ol': ('p',), 'table': ('p',), 'div': ('p',),
    'form': ('p',), 'section': ('p',), 'article': ('p',),
}

RAW_TEXT_TAGS = frozenset(('script', 'style'))


class Element:
    """One element. Truthiness follows lxml: an element without children is
    false, so ``if node:`` in a script means "has child elements"."""

    __slots__ = ('tag', 'attrib', 'text', 'tail', '_parent', '_children')

    def __init__(self, tag, attrib=None):
        self.tag = tag
        self.attrib = {} if attrib is None else attrib
        self.text = None
        self.tail = None
        self._parent = None
        self._children = []

    def __len__(self):
        return len(self._children)

    def __bool__(self):
        return len(self._children) > 0

    def __getitem__(self, index):
        return self._children[index]

    def __iter__(self):
        return iter(self._children)

    def __repr__(self):
        return '<Element %s at 0x%x>' % (self.tag, id(self))

    def __str__(self):
        return tostring(self)

    def append(self, child):
        child._parent = self
        self._children.append(child)

    def remove(self, child):
        self._children.remove(child)
        child._parent = None

    def get(self, key, default=None):
        return self.attrib.get(key, default)

    def keys(self):
        return self.attrib.keys()

    def values(self):
        return self.attrib.values()

    def items(self):
        return self.attrib.items()

    def getparent(self):
        return self._parent

    def getchildren(self):
        return list(self._children)

    def getprevious(self):
        parent = self._parent
        if parent is None:
            return None
        index = parent._children.index(self)
        return parent._children[index - 1] if index > 0 else None

    def getnext(self):
        parent = self._parent
        if parent is None:
            return None
        index = parent._children.index(self)
        return parent._children[index + 1] if index + 1 < len(parent._children) else None

    def iter(self, tag=None):
        if tag is None or tag == '*' or self.tag == tag:
            yield self
        for child in self._children:
            yield from child.iter(tag)

    def itertext(self):
        if self.text:
            yield self.text
        for child in self._children:
            yield from child.itertext()
            if child.tail:
                yield child.tail

    def text_content(self):
        return ''.join(self.itertext())

    def makeelement(self, tag, attrib=None):
        return Element(tag, attrib)

    def find(self, path):
        found = self.xpath(path)
        return found[0] if found else None

    def findall(self, path):
        return self.xpath(path)

    def xpath(self, expression):
        return xpath.evaluate(self, expression)

    # -- helpers used by the XPath engine and the shims ---------------------

    def text_nodes(self):
        """Direct text children, in document order (``text()``)."""
        nodes = []
        if self.text:
            nodes.append(self.text)
        for child in self._children:
            if child.tail:
                nodes.append(child.tail)
        return nodes

    def document(self):
        node = self
        while node._parent is not None:
            node = node._parent
        return node

    def document_key(self):
        key = []
        node = self
        while node._parent is not None:
            parent = node._parent
            key.append(parent._children.index(node))
            node = parent
        key.reverse()
        return tuple(key)


def _attributes(attrs):
    """Tag attributes by name. lxml gives an attribute written without a value
    its own name (``<input checked>`` reads back as ``checked="checked"``)."""
    return {name.lower(): (name.lower() if value is None else value) for name, value in attrs}


class _TreeBuilder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.document = Element(None)
        self._stack = [self.document]

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        closes = IMPLIED_END_TAGS.get(tag)
        if closes:
            while len(self._stack) > 1 and self._stack[-1].tag in closes:
                self._stack.pop()
        element = Element(tag, _attributes(attrs))
        self._stack[-1].append(element)
        if tag not in VOID_TAGS:
            self._stack.append(element)

    def handle_startendtag(self, tag, attrs):
        tag = tag.lower()
        element = Element(tag, _attributes(attrs))
        self._stack[-1].append(element)

    def handle_endtag(self, tag):
        tag = tag.lower()
        for index in range(len(self._stack) - 1, 0, -1):
            if self._stack[index].tag == tag:
                del self._stack[index:]
                return

    def handle_data(self, data):
        parent = self._stack[-1]
        if parent is self.document:
            return
        if parent._children:
            last = parent._children[-1]
            last.tail = (last.tail or '') + data
        else:
            parent.text = (parent.text or '') + data


def decode_html(data):
    if isinstance(data, str):
        return data
    data = bytes(data)
    head = data[:2048].lower()
    if b'charset=gb' in head or b'charset="gb' in head:
        return data.decode('gb18030', errors='replace')
    try:
        return data.decode('utf-8')
    except UnicodeDecodeError:
        return data.decode('gb18030', errors='replace')


def fromstring(data):
    """Parse HTML and return the ``<html>`` element, like ``etree.HTML``."""
    builder = _TreeBuilder()
    builder.feed(decode_html(data))
    builder.close()
    roots = builder.document._children
    for element in roots:
        if element.tag == 'html':
            for other in roots:
                if other is not element:
                    element.append(other)
            return element
    html = Element('html')
    for element in roots:
        html.append(element)
    builder.document.append(html)
    return html


def tostring(element, encoding=None, **_kwargs):
    parts = []
    _serialize(element, parts)
    text = ''.join(parts)
    if encoding in (None, 'unicode', str):
        return text
    return text.encode(encoding)


# libxml2 writes these without a value in HTML, whatever the value is.
BOOLEAN_ATTRS = frozenset((
    'checked', 'compact', 'declare', 'defer', 'disabled', 'ismap', 'multiple',
    'nohref', 'noresize', 'noshade', 'nowrap', 'readonly', 'selected',
))


def _attribute(name, value):
    if name in BOOLEAN_ATTRS:
        return ' %s' % name
    return ' %s="%s"' % (name, escape(value, quote=True))


def _serialize(element, parts):
    if element.tag is None:
        for child in element._children:
            _serialize(child, parts)
        return
    attributes = ''.join(_attribute(name, value) for name, value in element.attrib.items())
    if element.tag in VOID_TAGS:
        parts.append('<%s%s>' % (element.tag, attributes))
    else:
        parts.append('<%s%s>' % (element.tag, attributes))
        if element.text:
            parts.append(escape(element.text, quote=False))
        for child in element._children:
            # A child's tail text is written right after the child itself.
            _serialize(child, parts)
        parts.append('</%s>' % element.tag)
    if element.tail:
        parts.append(escape(element.tail, quote=False))


# Imported at the bottom so Element already exists for the evaluator; keeping
# the import eager means the sandbox never has to read this file again.
from . import xpath  # noqa: E402
