"""Host-controlled ``Crypto`` (pycryptodome) compatibility layer.

Only the algorithms the sampled public Spider scripts actually use are
provided: AES in ECB/CBC/CTR mode, MD5/SHA hashes, PKCS#7 padding and CTR
counters. RSA and ARC4 are recognised imports that raise
:class:`UnsupportedFeature` when used, so a source that needs them is reported
as unsupported instead of crashing in an unclear way.
"""
import hashlib
import importlib.machinery
import os
import sys
import types

from .aes import BLOCK_SIZE, AESCore, CbcMode, CtrMode, EcbMode
from .errors import UnsupportedFeature

_urandom = os.urandom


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


def _unsupported(feature):
    def fail(*_args, **_kwargs):
        raise UnsupportedFeature('MacBox 沙箱不支持 %s' % feature)
    return fail


class _Hash:
    def __init__(self, factory, data=b''):
        self._hash = factory()
        if data:
            self._hash.update(data)

    def update(self, data):
        self._hash.update(data)
        return self

    def digest(self):
        return self._hash.digest()

    def hexdigest(self):
        return self._hash.hexdigest()

    def copy(self):
        clone = _Hash.__new__(_Hash)
        clone._hash = self._hash.copy()
        return clone


def _hash_module(name, factory):
    module = _module(name)
    module.new = lambda data=None: _Hash(factory, data or b'')
    module.digest_size = factory().digest_size
    module.block_size = factory().block_size
    return module


def _pad(data, block_size, style='pkcs7'):
    if style != 'pkcs7':
        raise UnsupportedFeature('MacBox 沙箱仅支持 pkcs7 填充')
    data = bytes(data)
    missing = block_size - len(data) % block_size
    return data + bytes([missing]) * missing


def _unpad(data, block_size, style='pkcs7'):
    if style != 'pkcs7':
        raise UnsupportedFeature('MacBox 沙箱仅支持 pkcs7 填充')
    data = bytes(data)
    if not data or len(data) % block_size != 0:
        raise ValueError('Input data must be padded')
    missing = data[-1]
    if missing < 1 or missing > block_size or data[-missing:] != bytes([missing]) * missing:
        raise ValueError('Padding is incorrect')
    return data[:-missing]


class _Counter:
    def __init__(self, nbits, prefix=b'', initial_value=1, allow_wraparound=False):
        if nbits % 8 != 0 or nbits <= 0:
            raise ValueError('Counter size must be a positive multiple of 8 bits')
        self._nbits = nbits
        self._prefix = bytes(prefix)
        self._limit = 1 << nbits
        self.value = int(initial_value) % self._limit
        self.allow_wraparound = allow_wraparound

    def __int__(self):
        return self.value

    def __next__(self):
        self.value += 1
        if self.value >= self._limit:
            if not self.allow_wraparound:
                raise OverflowError('The counter has wrapped around')
            self.value %= self._limit
        return self.value


def _counter_new(nbits, prefix=b'', suffix=b'', initial_value=1, little_endian=False,
                 allow_wraparound=False):
    if suffix or little_endian:
        raise UnsupportedFeature('Counter 后缀或小端计数')
    return _Counter(nbits, prefix, initial_value, allow_wraparound)


def _aes_new(key, mode, iv=None, nonce=None, initial_value=None, counter=None, **_kwargs):
    core = AESCore(key)
    if mode == 1:
        return EcbMode(core)
    if mode == 2:
        if iv is None:
            raise ValueError('CBC mode needs an IV')
        return CbcMode(core, iv)
    if mode == 6:
        if counter is not None:
            nbits = getattr(counter, '_nbits', BLOCK_SIZE * 8)
            prefix = getattr(counter, '_prefix', b'')
            counter_bytes = nbits // 8
            if len(prefix) + counter_bytes != BLOCK_SIZE:
                raise ValueError('Counter prefix and counter must fill the %d byte block' % BLOCK_SIZE)
            return CtrMode(core, prefix, getattr(counter, 'value', 0), counter_bytes)
        nonce = b'' if nonce is None else bytes(nonce)
        if len(nonce) >= BLOCK_SIZE:
            # The remaining bytes are the counter, so it must keep at least one.
            raise ValueError('CTR nonce must be shorter than the block size')
        if initial_value is None:
            initial_value = 0
        return CtrMode(core, nonce, initial_value, BLOCK_SIZE - len(nonce))
    raise UnsupportedFeature('MacBox 沙箱不支持该 AES 工作模式')


def install():
    """Register the shim modules in sys.modules before the sandbox is sealed."""
    crypto = _module('Crypto', package=True)
    crypto.__doc__ = 'MacBox 沙箱内的受限 pycryptodome 兼容层。'
    cipher = _module('Crypto.Cipher', package=True)
    aes = _module('Crypto.Cipher.AES')
    aes.new = _aes_new
    aes.block_size = BLOCK_SIZE
    aes.MODE_ECB = 1
    aes.MODE_CBC = 2
    aes.MODE_CFB = 3
    aes.MODE_OFB = 5
    aes.MODE_CTR = 6
    aes.MODE_OPENPGP = 7
    aes.MODE_CCM = 8
    aes.MODE_EAX = 9
    aes.MODE_SIV = 10
    aes.MODE_GCM = 11
    aes.MODE_OCB = 12
    arc4 = _module('Crypto.Cipher.ARC4')
    arc4.new = _unsupported('ARC4 流加密')
    pkcs1 = _module('Crypto.Cipher.PKCS1_v1_5')
    pkcs1.new = _unsupported('RSA PKCS#1 v1.5 加密')
    _module('Crypto.Hash', package=True)
    _hash_module('Crypto.Hash.MD5', hashlib.md5)
    _hash_module('Crypto.Hash.SHA1', hashlib.sha1)
    _hash_module('Crypto.Hash.SHA256', hashlib.sha256)
    _module('Crypto.Util', package=True)
    padding = _module('Crypto.Util.Padding')
    padding.pad = _pad
    padding.unpad = _unpad
    counter = _module('Crypto.Util.Counter')
    counter.new = _counter_new
    random_module = _module('Crypto.Random')
    random_module.get_random_bytes = lambda count: _urandom(count)
    _module('Crypto.PublicKey', package=True)
    rsa = _module('Crypto.PublicKey.RSA')
    rsa.import_key = _unsupported('RSA 密钥')
    rsa.generate = _unsupported('RSA 密钥')
    return crypto
