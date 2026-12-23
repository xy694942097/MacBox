"""A small XPath 1.0 evaluator for :mod:`macbox_py.htmltree`.

It covers the subset real TVBox Python Spider scripts use: child, descendant,
parent, ancestor, self and sibling axes; ``text()``, ``node()``, attribute
steps; positional, attribute, ``contains()``, ``not()``, ``text()`` and
``and``/``or`` predicates; unions; and the common string functions.

Anything outside the subset raises :class:`XPathError` instead of silently
returning a wrong result.
"""
from .htmltree import Element


class XPathError(ValueError):
    """The expression uses something this evaluator does not implement."""


FUNCTIONS = frozenset((
    'boolean', 'ceiling', 'concat', 'contains', 'count', 'false', 'floor',
    'last', 'local-name', 'name', 'normalize-space', 'not', 'number',
    'position', 'round', 'starts-with', 'string', 'string-length', 'substring-after',
    'substring-before', 'sum', 'translate', 'true',
))

AXES = frozenset((
    'ancestor', 'ancestor-or-self', 'child', 'descendant', 'descendant-or-self',
    'following-sibling', 'parent', 'preceding-sibling', 'self',
))

REVERSE_AXES = frozenset(('ancestor', 'ancestor-or-self', 'preceding-sibling'))

COMPARISON_OPS = frozenset(('=', '!=', '<', '<=', '>', '>='))

_NAME_EXTRA = '_-.:'


def _tokenize(expression):
    tokens = []
    index = 0
    length = len(expression)
    while index < length:
        char = expression[index]
        if char.isspace():
            index += 1
            continue
        if char in '\'"':
            end = expression.find(char, index + 1)
            if end < 0:
                raise XPathError('XPath 字符串未闭合')
            tokens.append(('string', expression[index + 1:end]))
            index = end + 1
            continue
        if char.isdigit() or (char == '.' and index + 1 < length and expression[index + 1].isdigit()):
            end = index
            while end < length and (expression[end].isdigit() or expression[end] == '.'):
                end += 1
            tokens.append(('number', float(expression[index:end])))
            index = end
            continue
        if expression.startswith('//', index):
            tokens.append(('//', '//'))
            index += 2
            continue
        if expression.startswith('::', index):
            tokens.append(('::', '::'))
            index += 2
            continue
        if expression.startswith('..', index):
            tokens.append(('name', '..'))
            index += 2
            continue
        if expression.startswith('!=', index) or expression.startswith('<=', index) or expression.startswith('>=', index):
            tokens.append(('op', expression[index:index + 2]))
            index += 2
            continue
        if char in '/[]()@|,=<>+-*':
            tokens.append((char, char))
            index += 1
            continue
        if char == '.':
            tokens.append(('name', '.'))
            index += 1
            continue
        if char == '$':
            raise XPathError('XPath 不支持变量引用')
        if char.isalpha() or char == '_':
            end = index + 1
            while end < length and (expression[end].isalnum() or expression[end] in _NAME_EXTRA):
                if expression[end] == ':' and expression.startswith('::', end):
                    break  # an axis specifier such as ancestor::, not a namespaced name
                end += 1
            tokens.append(('name', expression[index:end]))
            index = end
            continue
        raise XPathError('XPath 含有无法识别的字符 %r' % char)
    return tokens


class _Parser:
    def __init__(self, tokens):
        self._tokens = tokens
        self._pos = 0

    def _peek(self, offset=0):
        position = self._pos + offset
        return self._tokens[position] if position < len(self._tokens) else (None, None)

    def _next(self):
        token = self._peek()
        self._pos += 1
        return token

    def _accept(self, kind, value=None):
        token_kind, token_value = self._peek()
        if token_kind == kind and (value is None or token_value == value):
            self._pos += 1
            return True
        return False

    def _expect(self, kind, value=None):
        if not self._accept(kind, value):
            raise XPathError('XPath 语法错误：期望 %s' % (value or kind))

    def parse(self):
        if not self._tokens:
            raise XPathError('XPath 表达式为空')
        tree = self._parse_union()
        if self._pos != len(self._tokens):
            raise XPathError('XPath 表达式有多余内容')
        return tree

    def _parse_union(self):
        left = self._parse_or()
        while self._accept('|'):
            left = ('union', left, self._parse_or())
        return left

    def _parse_or(self):
        left = self._parse_and()
        while self._accept('name', 'or'):
            left = ('binary', 'or', left, self._parse_and())
        return left

    def _parse_and(self):
        left = self._parse_comparison()
        while self._accept('name', 'and'):
            left = ('binary', 'and', left, self._parse_comparison())
        return left

    def _parse_comparison(self):
        left = self._parse_additive()
        kind, value = self._peek()
        if (kind == 'op' or kind == '=' or kind == '<' or kind == '>') and value in COMPARISON_OPS:
            self._next()
            return ('binary', value, left, self._parse_additive())
        return left

    def _parse_additive(self):
        left = self._parse_multiplicative()
        while True:
            kind, _ = self._peek()
            if kind not in ('+', '-'):
                return left
            self._next()
            left = ('binary', kind, left, self._parse_multiplicative())

    def _parse_multiplicative(self):
        left = self._parse_unary()
        while True:
            kind, value = self._peek()
            if kind == '*' or (kind == 'name' and value in ('div', 'mod')):
                self._next()
                left = ('binary', value, left, self._parse_unary())
                continue
            return left

    def _parse_unary(self):
        if self._accept('-'):
            return ('unary', self._parse_unary())
        return self._parse_primary()

    def _parse_primary(self):
        kind, value = self._peek()
        if kind in ('number', 'string'):
            self._next()
            return (kind, value)
        if kind == '(':
            self._next()
            tree = self._parse_union()
            self._expect(')')
            return tree
        if kind == 'name' and value in FUNCTIONS and self._peek(1)[0] == '(':
            self._next()
            self._expect('(')
            args = []
            if not self._accept(')'):
                args.append(self._parse_union())
                while self._accept(','):
                    args.append(self._parse_union())
                self._expect(')')
            return ('func', value, args)
        if kind in ('/', '//', 'name', '@', '*'):
            return self._parse_path()
        raise XPathError('XPath 含有不支持的表达式')

    def _parse_path(self):
        steps = []
        absolute = False
        if self._accept('//'):
            absolute = True
            steps.append(('descendant-or-self', ('node',), []))
            steps.append(self._parse_step())
        elif self._accept('/'):
            absolute = True
            steps.append(self._parse_step())
        else:
            steps.append(self._parse_step())
        while True:
            if self._accept('//'):
                steps.append(('descendant-or-self', ('node',), []))
                steps.append(self._parse_step())
            elif self._accept('/'):
                steps.append(self._parse_step())
            else:
                return ('path', steps, absolute)

    def _parse_step(self):
        axis = 'child'
        if self._accept('@'):
            axis = 'attribute'
        else:
            kind, value = self._peek()
            if kind == 'name' and self._peek(1)[0] == '::':
                self._next()
                self._next()
                if value not in AXES:
                    raise XPathError('XPath 不支持轴 %s' % value)
                axis = value
        kind, value = self._peek()
        if kind == '*':
            self._next()
            test = ('any',)
        elif kind == 'name':
            self._next()
            if value == '.':
                axis, test = 'self', ('node',)
            elif value == '..':
                axis, test = 'parent', ('node',)
            elif value in ('text', 'node') and self._peek()[0] == '(':
                self._next()
                self._expect(')')
                test = ('text',) if value == 'text' else ('node',)
            else:
                test = ('name', value)
        else:
            raise XPathError('XPath 步骤无效')
        predicates = []
        while self._accept('['):
            predicates.append(self._parse_union())
            self._expect(']')
        return (axis, test, predicates)


_PARSE_CACHE = {}


def _parse(expression):
    if not isinstance(expression, str):
        raise XPathError('XPath 表达式必须是字符串')
    cached = _PARSE_CACHE.get(expression)
    if cached is None:
        cached = _Parser(_tokenize(expression)).parse()
        if len(_PARSE_CACHE) >= 512:
            _PARSE_CACHE.clear()
        _PARSE_CACHE[expression] = cached
    return cached


class _Context:
    __slots__ = ('node', 'position', 'size')

    def __init__(self, node, position=1, size=1):
        self.node = node
        self.position = position
        self.size = size


def _descendants(node):
    stack = list(reversed(node._children))
    while stack:
        current = stack.pop()
        yield current
        stack.extend(reversed(current._children))


def _ancestors(node):
    current = node._parent
    while current is not None:
        yield current
        current = current._parent


class _TextNode(str):
    """A text result that remembers its position for document-order sorting."""

    __slots__ = ('_key',)

    def __new__(cls, value, key):
        node = str.__new__(cls, value)
        node._key = key
        return node


def _order_key(item):
    """Sort key shared by elements and text nodes."""
    return item._key if isinstance(item, _TextNode) else _text_key(item)


def _text_key(node):
    """Position of ``node`` in document order.

    Children of a node are ordered text, element, tail, element, tail, ...
    so an element at child index ``i`` sits at ``2i + 1``.
    """
    key = []
    current = node
    while current._parent is not None:
        parent = current._parent
        key.append(2 * parent._children.index(current) + 1)
        current = parent
    key.reverse()
    return tuple(key)


def _children_with_text(node):
    """Child nodes of ``node`` in document order: text, elements, tails."""
    key = _text_key(node)
    if node.text:
        yield _TextNode(node.text, key + (0,))
    for index, child in enumerate(node._children):
        yield child
        if child.tail:
            yield _TextNode(child.tail, key + (2 * index + 2,))


def _walk(node, include_self):
    """``node`` (optionally) and everything below it, in document order."""
    if include_self:
        yield node
    yield from _children_with_text(node)
    for child in node._children:
        yield from _walk(child, False)


def _text_children(node):
    """Text children of an element (``child::text()``)."""
    return [item for item in _children_with_text(node) if isinstance(item, _TextNode)]


def _nodes_on_axis(node, axis):
    """Every node (elements and text) an axis selects from ``node``."""
    if axis == 'child':
        return list(_children_with_text(node))
    if axis == 'descendant':
        return list(_walk(node, False))
    if axis == 'descendant-or-self':
        return list(_walk(node, True))
    if axis == 'self':
        return [node]
    if axis == 'parent':
        return [] if node._parent is None else [node._parent]
    if axis == 'ancestor':
        return list(_ancestors(node))
    if axis == 'ancestor-or-self':
        return [node] + list(_ancestors(node))
    if axis in ('following-sibling', 'preceding-sibling'):
        if node._parent is None:
            return []
        key = _text_key(node)
        siblings = list(_children_with_text(node._parent))
        if axis == 'following-sibling':
            return [item for item in siblings if _order_key(item) > key]
        return [item for item in siblings if _order_key(item) < key]
    raise XPathError('XPath 不支持轴 %s' % axis)


def _text_on_axis(node, axis):
    """Text nodes selected by ``text()`` on the axes where they can occur."""
    if axis == 'child':
        return _text_children(node)
    if axis == 'descendant':
        return [item for item in _walk(node, False) if isinstance(item, _TextNode)]
    if axis == 'descendant-or-self':
        return [item for item in _walk(node, True) if isinstance(item, _TextNode)]
    if axis == 'self':
        return []
    if axis == 'parent':
        return [] if node._parent is None else _text_children(node._parent)
    if axis in ('ancestor', 'ancestor-or-self'):
        ancestors = [node] if axis == 'ancestor-or-self' else []
        ancestors.extend(_ancestors(node))
        return [item for ancestor in ancestors for item in _text_children(ancestor)]
    if axis in ('following-sibling', 'preceding-sibling'):
        if node._parent is None:
            return []
        key = _text_key(node)
        texts = _text_children(node._parent)
        if axis == 'following-sibling':
            return [item for item in texts if item._key > key]
        return [item for item in texts if item._key < key]
    raise XPathError('XPath text() 不支持轴 %s' % axis)


def _axis(node, axis, test):
    kind = test[0]
    if axis == 'attribute':
        if kind != 'name':
            raise XPathError('XPath 不支持属性通配符')
        value = node.attrib.get(test[1])
        return [] if value is None else [value]
    if axis == 'child':
        candidates = node._children
    elif axis == 'self':
        candidates = [node]
    elif axis == 'parent':
        candidates = [] if node._parent is None else [node._parent]
    elif axis == 'descendant':
        candidates = list(_descendants(node))
    elif axis == 'descendant-or-self':
        candidates = [node] + list(_descendants(node))
    elif axis == 'ancestor':
        candidates = list(_ancestors(node))
    elif axis == 'ancestor-or-self':
        candidates = [node] + list(_ancestors(node))
    elif axis in ('following-sibling', 'preceding-sibling'):
        parent = node._parent
        if parent is None:
            candidates = []
        else:
            index = parent._children.index(node)
            candidates = parent._children[index + 1:] if axis == 'following-sibling' else parent._children[:index]
    else:
        raise XPathError('XPath 不支持轴 %s' % axis)
    if kind == 'name':
        return [item for item in candidates if item.tag == test[1]]
    if kind == 'any':
        return list(candidates)
    if kind == 'text':
        return _text_on_axis(node, axis)
    if kind == 'node':
        return _nodes_on_axis(node, axis)
    raise XPathError('XPath 节点测试无效')


def _unique_in_document_order(elements):
    seen = set()
    result = []
    for element in elements:
        if id(element) not in seen:
            seen.add(id(element))
            result.append(element)
    result.sort(key=lambda element: element.document_key())
    return result


def _eval_path(steps, absolute, context):
    nodes = [context.node.document()] if absolute else [context.node]
    for axis, test, predicates in steps:
        collected = []
        for node in nodes:
            if not isinstance(node, Element):
                continue  # text and attribute results have no children
            collected.extend(_axis(node, axis, test))
        if collected and all(isinstance(item, Element) for item in collected):
            collected = _unique_in_document_order(collected)
        elif any(isinstance(item, _TextNode) for item in collected):
            # Elements and text nodes use the same numbering, so one sort is enough.
            collected.sort(key=_order_key)
        nodes = collected
        reverse = axis in REVERSE_AXES
        for predicate in predicates:
            size = len(nodes)
            kept = []
            for index, node in enumerate(nodes):
                position = size - index if reverse else index + 1
                value = _eval(predicate, _Context(node, position, size))
                if isinstance(value, float):
                    keep = position == value
                else:
                    keep = _boolean(value)
                if keep:
                    kept.append(node)
            nodes = kept
    return nodes


def _number_to_string(value):
    if value != value:
        return 'NaN'
    if value == float('inf'):
        return 'Infinity'
    if value == float('-inf'):
        return '-Infinity'
    if value == int(value):
        return str(int(value))
    return repr(value)


def _string(value):
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, float):
        return _number_to_string(value)
    if isinstance(value, list):
        return _string(value[0]) if value else ''
    if isinstance(value, Element):
        return value.text_content()
    return '' if value is None else str(value)


def _boolean(value):
    if isinstance(value, list):
        return len(value) > 0
    if isinstance(value, str):
        return len(value) > 0
    if isinstance(value, float):
        return value == value and value != 0
    return bool(value)


def _number(value):
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, float):
        return value
    try:
        return float(_string(value).strip())
    except ValueError:
        return float('nan')


def _compare_scalar(op, left, right):
    if op in ('<', '<=', '>', '>='):
        left, right = _number(left), _number(right)
        if left != left or right != right:
            return False
    elif isinstance(left, bool) or isinstance(right, bool):
        left, right = _boolean(left), _boolean(right)
    elif isinstance(left, float) or isinstance(right, float):
        left, right = _number(left), _number(right)
        if left != left or right != right:
            return False
    else:
        left, right = _string(left), _string(right)
    if op == '=':
        return left == right
    if op == '!=':
        return left != right
    if op == '<':
        return left < right
    if op == '<=':
        return left <= right
    if op == '>':
        return left > right
    return left >= right


def _compare(op, left, right):
    if isinstance(left, list) and isinstance(right, list):
        return any(_compare_scalar(op, _string(a), _string(b)) for a in left for b in right)
    if isinstance(left, list) or isinstance(right, list):
        nodes, other = (left, right) if isinstance(left, list) else (right, left)
        if isinstance(other, str) or isinstance(other, bool):
            return any(_compare_scalar(op, _string(node), other) for node in nodes)
        return any(_compare_scalar(op, _number(node), other) for node in nodes)
    return _compare_scalar(op, left, right)


def _function(name, args, context):
    if name == 'contains':
        return _string(args[0]).find(_string(args[1])) >= 0
    if name == 'not':
        return not _boolean(args[0])
    if name == 'string':
        return _string(args[0] if args else context.node)
    if name == 'normalize-space':
        return ' '.join(_string(args[0] if args else context.node).split())
    if name == 'starts-with':
        return _string(args[0]).startswith(_string(args[1]))
    if name == 'position':
        return float(context.position)
    if name == 'last':
        return float(context.size)
    if name == 'count':
        return float(len(args[0])) if isinstance(args[0], list) else 0.0
    if name in ('local-name', 'name'):
        if args and isinstance(args[0], list):
            first = args[0][0] if args[0] else None
        else:
            first = context.node
        return first.tag if isinstance(first, Element) and first.tag else ''
    if name == 'concat':
        return ''.join(_string(arg) for arg in args)
    if name == 'substring-before':
        text, marker = _string(args[0]), _string(args[1])
        index = text.find(marker)
        return text[:index] if index >= 0 else ''
    if name == 'substring-after':
        text, marker = _string(args[0]), _string(args[1])
        index = text.find(marker)
        return text[index + len(marker):] if index >= 0 else ''
    if name == 'string-length':
        return float(len(_string(args[0] if args else context.node)))
    if name == 'boolean':
        return _boolean(args[0])
    if name == 'true':
        return True
    if name == 'false':
        return False
    if name == 'number':
        return _number(args[0] if args else context.node)
    if name == 'sum':
        return sum(_number(node) for node in args[0]) if isinstance(args[0], list) else float('nan')
    if name == 'translate':
        mapping = {}
        for index, char in enumerate(_string(args[1])):
            if char not in mapping:
                mapping[char] = _string(args[2])[index] if index < len(_string(args[2])) else ''
        return ''.join(mapping.get(char, char) for char in _string(args[0]))
    if name in ('floor', 'ceiling', 'round'):
        value = _number(args[0])
        if value != value:
            return value
        if name == 'floor':
            return float(int(value) - (1 if value < 0 and value != int(value) else 0))
        if name == 'ceiling':
            return float(int(value) + (1 if value > 0 and value != int(value) else 0))
        return float(int(value + 0.5)) if value >= 0 else -float(int(-value + 0.5))
    raise XPathError('XPath 不支持函数 %s()' % name)


def _eval(tree, context):
    kind = tree[0]
    if kind in ('number', 'string'):
        return tree[1]
    if kind == 'path':
        return _eval_path(tree[1], tree[2], context)
    if kind == 'func':
        return _function(tree[1], [_eval(arg, context) for arg in tree[2]], context)
    if kind == 'unary':
        return -_number(_eval(tree[1], context))
    if kind == 'union':
        left = _eval(tree[1], context)
        right = _eval(tree[2], context)
        merged = list(left) + list(right)
        if merged and isinstance(merged[0], Element):
            return _unique_in_document_order(merged)
        seen = set()
        unique = []
        for item in merged:
            if item not in seen:
                seen.add(item)
                unique.append(item)
        return unique
    if kind == 'binary':
        op = tree[1]
        if op == 'and':
            return _boolean(_eval(tree[2], context)) and _boolean(_eval(tree[3], context))
        if op == 'or':
            return _boolean(_eval(tree[2], context)) or _boolean(_eval(tree[3], context))
        left = _eval(tree[2], context)
        right = _eval(tree[3], context)
        if op in COMPARISON_OPS:
            return _compare(op, left, right)
        left, right = _number(left), _number(right)
        if op == '+':
            return left + right
        if op == '-':
            return left - right
        if op == '*':
            return left * right
        if op == 'div':
            return left / right if right else float('nan')
        return float('nan') if not right else left % right
    raise XPathError('XPath 表达式无效')


def evaluate(node, expression):
    """Evaluate ``expression`` with ``node`` as the context node.

    Node-sets come back as lists of elements or strings, like lxml.
    """
    result = _eval(_parse(expression), _Context(node))
    if isinstance(result, list):
        return [str(item) if isinstance(item, _TextNode) else item for item in result]
    return result
