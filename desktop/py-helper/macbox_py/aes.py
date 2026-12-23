"""Pure-Python AES (ECB/CBC/CTR) for the ``Crypto.Cipher.AES`` shim.

Spider scripts use AES to decrypt API payloads and playlists. MacBox does not
ship a native crypto library into the sandbox, so this module implements the
standard FIPS-197 algorithm directly. It is intentionally small and slow; the
host limits response sizes, so the amount of data is bounded.
"""

SBOX = [0] * 256
INV_SBOX = [0] * 256


def _build_sbox():
    p = 1
    q = 1
    while True:
        p = (p ^ ((p << 1) & 0xFF) ^ (0x1B if p & 0x80 else 0)) & 0xFF
        q ^= (q << 1) & 0xFF
        q ^= (q << 2) & 0xFF
        q ^= (q << 4) & 0xFF
        if q & 0x80:
            q ^= 0x09
        q &= 0xFF
        value = q ^ ((q << 1) | (q >> 7)) ^ ((q << 2) | (q >> 6)) ^ ((q << 3) | (q >> 5)) ^ ((q << 4) | (q >> 4))
        SBOX[p] = (value ^ 0x63) & 0xFF
        if p == 1:
            break
    SBOX[0] = 0x63
    for index, value in enumerate(SBOX):
        INV_SBOX[value] = index


_build_sbox()

RCON = (0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36, 0x6C, 0xD8, 0xAB, 0x4D)
BLOCK_SIZE = 16


def _xtime(value):
    value <<= 1
    if value & 0x100:
        value ^= 0x11B
    return value & 0xFF


def _shift_rows(state):
    return [state[(i & 3) + 4 * (((i >> 2) + (i & 3)) & 3)] for i in range(16)]


def _inv_shift_rows(state):
    return [state[(i & 3) + 4 * (((i >> 2) - (i & 3)) & 3)] for i in range(16)]


def _mix_columns(state):
    out = [0] * 16
    for column in range(4):
        i = 4 * column
        a0, a1, a2, a3 = state[i], state[i + 1], state[i + 2], state[i + 3]
        total = a0 ^ a1 ^ a2 ^ a3
        out[i] = a0 ^ total ^ _xtime(a0 ^ a1)
        out[i + 1] = a1 ^ total ^ _xtime(a1 ^ a2)
        out[i + 2] = a2 ^ total ^ _xtime(a2 ^ a3)
        out[i + 3] = a3 ^ total ^ _xtime(a3 ^ a0)
    return out


def _inv_mix_columns(state):
    out = [0] * 16
    for column in range(4):
        i = 4 * column
        a0, a1, a2, a3 = state[i], state[i + 1], state[i + 2], state[i + 3]
        u = _xtime(_xtime(a0 ^ a2))
        v = _xtime(_xtime(a1 ^ a3))
        a0 ^= u
        a1 ^= v
        a2 ^= u
        a3 ^= v
        total = a0 ^ a1 ^ a2 ^ a3
        out[i] = a0 ^ total ^ _xtime(a0 ^ a1)
        out[i + 1] = a1 ^ total ^ _xtime(a1 ^ a2)
        out[i + 2] = a2 ^ total ^ _xtime(a2 ^ a3)
        out[i + 3] = a3 ^ total ^ _xtime(a3 ^ a0)
    return out


class AESCore:
    """Key schedule plus single-block encryption and decryption."""

    def __init__(self, key):
        key = bytes(key)
        if len(key) not in (16, 24, 32):
            raise ValueError('Incorrect AES key length (%d bytes)' % len(key))
        key_words = len(key) // 4
        self.rounds = key_words + 6
        words = [list(key[4 * i:4 * i + 4]) for i in range(key_words)]
        for i in range(key_words, 4 * (self.rounds + 1)):
            temp = list(words[i - 1])
            if i % key_words == 0:
                temp = [SBOX[b] for b in temp[1:] + temp[:1]]
                temp[0] ^= RCON[i // key_words - 1]
            elif key_words > 6 and i % key_words == 4:
                temp = [SBOX[b] for b in temp]
            words.append([words[i - key_words][j] ^ temp[j] for j in range(4)])
        self._words = words

    def _add_round_key(self, state, round_index):
        base = round_index * 4
        words = self._words
        return [state[i] ^ words[base + (i >> 2)][i & 3] for i in range(16)]

    def encrypt_block(self, block):
        state = self._add_round_key(list(block), 0)
        for round_index in range(1, self.rounds):
            state = _mix_columns(_shift_rows([SBOX[b] for b in state]))
            state = self._add_round_key(state, round_index)
        state = _shift_rows([SBOX[b] for b in state])
        return bytes(self._add_round_key(state, self.rounds))

    def decrypt_block(self, block):
        state = self._add_round_key(list(block), self.rounds)
        for round_index in range(self.rounds - 1, 0, -1):
            state = _inv_shift_rows(state)
            state = self._add_round_key([INV_SBOX[b] for b in state], round_index)
            state = _inv_mix_columns(state)
        state = _inv_shift_rows(state)
        state = [INV_SBOX[b] for b in state]
        return bytes(self._add_round_key(state, 0))


class EcbMode:
    mode = 1

    def __init__(self, core):
        self._core = core
        self.block_size = BLOCK_SIZE

    def encrypt(self, data):
        return _map_blocks(self._core.encrypt_block, data)

    def decrypt(self, data):
        return _map_blocks(self._core.decrypt_block, data)


class CbcMode:
    mode = 2

    def __init__(self, core, iv):
        iv = bytes(iv)
        if len(iv) != BLOCK_SIZE:
            raise ValueError('Incorrect IV length (it must be 16 bytes long)')
        self._core = core
        self.iv = iv
        self.block_size = BLOCK_SIZE

    def encrypt(self, data):
        data = _aligned(data)
        previous = list(self.iv)
        out = bytearray()
        for offset in range(0, len(data), BLOCK_SIZE):
            block = [data[offset + i] ^ previous[i] for i in range(BLOCK_SIZE)]
            previous = list(self._core.encrypt_block(block))
            out += bytes(previous)
        return bytes(out)

    def decrypt(self, data):
        data = _aligned(data)
        previous = list(self.iv)
        out = bytearray()
        for offset in range(0, len(data), BLOCK_SIZE):
            block = list(data[offset:offset + BLOCK_SIZE])
            plain = self._core.decrypt_block(block)
            out += bytes(plain[i] ^ previous[i] for i in range(BLOCK_SIZE))
            previous = block
        return bytes(out)


class CtrMode:
    mode = 6

    def __init__(self, core, nonce=b'', initial_value=0, counter_bytes=BLOCK_SIZE):
        nonce = bytes(nonce)
        if len(nonce) > BLOCK_SIZE:
            raise ValueError('Nonce must be at most 16 bytes long')
        self._core = core
        self.nonce = nonce
        self._counter_bytes = counter_bytes
        self._initial = int(initial_value)
        self._limit = 1 << (8 * counter_bytes)
        self.block_size = BLOCK_SIZE

    def _counter_block(self, index):
        value = self._initial + index
        if value >= self._limit:
            raise OverflowError('The counter has wrapped around in CTR mode')
        return self.nonce + value.to_bytes(self._counter_bytes, 'big')

    def encrypt(self, data):
        data = bytes(data)
        out = bytearray()
        for index, offset in enumerate(range(0, len(data), BLOCK_SIZE)):
            stream = self._core.encrypt_block(self._counter_block(index))
            chunk = data[offset:offset + BLOCK_SIZE]
            out += bytes(chunk[i] ^ stream[i] for i in range(len(chunk)))
        return bytes(out)

    def decrypt(self, data):
        return self.encrypt(data)


def _aligned(data):
    data = bytes(data)
    if len(data) % BLOCK_SIZE != 0:
        raise ValueError('Data must be aligned to block boundary in ECB and CBC mode')
    return data


def _map_blocks(function, data):
    data = _aligned(data)
    return b''.join(function(data[offset:offset + BLOCK_SIZE]) for offset in range(0, len(data), BLOCK_SIZE))
