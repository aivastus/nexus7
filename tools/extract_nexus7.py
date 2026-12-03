#!/usr/bin/env python3
"""
Deterministic asset extractor for Andromeda's Nexus 7 (1994) from artifact/nexus7.exe.

Unpacks all 18 embedded LHA (-lh5-) compressed blobs + raw data block, converts
the original The Player 6.0A (P60A) music module into a bit-exact standard
ProTracker M.K. .mod, decodes the shared 2560-entry sine LUT, and extracts
verified binary assets for Part 1 (Opening Credits + DLTA animation) into assets/.
"""

import os
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_EXE = ROOT / "artifact" / "nexus7.exe"
UNPACK_DIR = ROOT / "work" / "unpacked"
ASSETS_DIR = ROOT / "assets"

PT_PERIODS = [
    0,
    856, 808, 762, 720, 678, 640, 604, 570, 538, 508, 480, 453,
    428, 404, 381, 360, 339, 320, 302, 285, 269, 254, 240, 226,
    214, 202, 190, 180, 170, 160, 151, 143, 135, 127, 120, 113,
]


class BitReader:
    def __init__(self, data: bytes, pos: int = 0):
        self.data = data
        self.pos = pos
        self.bitbuf = 0
        self.bitcnt = 0

    def _fill(self, n: int) -> None:
        while self.bitcnt < n:
            if self.pos + 1 < len(self.data):
                w = (self.data[self.pos] << 8) | self.data[self.pos + 1]
                self.pos += 2
            elif self.pos < len(self.data):
                w = self.data[self.pos] << 8
                self.pos += 1
            else:
                w = 0
            self.bitbuf = (self.bitbuf << 16) | w
            self.bitcnt += 16

    def peek(self, n: int) -> int:
        if n == 0:
            return 0
        self._fill(n)
        return (self.bitbuf >> (self.bitcnt - n)) & ((1 << n) - 1)

    def drop(self, n: int) -> None:
        self._fill(n)
        self.bitcnt -= n
        self.bitbuf &= (1 << self.bitcnt) - 1

    def get(self, n: int) -> int:
        if n == 0:
            return 0
        v = self.peek(n)
        self.drop(n)
        return v


def build_huff_table(lengths):
    max_len = max(lengths) if lengths else 0
    if max_len == 0:
        return None
    count = [0] * (max_len + 1)
    for l in lengths:
        if l > 0:
            count[l] += 1
    next_code = [0] * (max_len + 1)
    code = 0
    for bits in range(1, max_len + 1):
        code = (code + count[bits - 1]) << 1
        next_code[bits] = code
    lut_bits = min(12, max_len)
    lut = [None] * (1 << lut_bits)
    deep = {}
    for sym, l in enumerate(lengths):
        if l == 0:
            continue
        c = next_code[l]
        next_code[l] += 1
        if l <= lut_bits:
            shift = lut_bits - l
            base = c << shift
            for k in range(1 << shift):
                lut[base | k] = (sym, l)
        else:
            deep[(l, c)] = sym
    return (lut_bits, lut, deep, max_len)


def decode_huff(br: BitReader, tbl):
    if isinstance(tbl, int):
        return tbl
    lut_bits, lut, deep, max_len = tbl
    entry = lut[br.peek(lut_bits)]
    if entry is not None:
        sym, l = entry
        br.drop(l)
        return sym
    for l in range(lut_bits + 1, max_len + 1):
        sym = deep.get((l, br.peek(l)))
        if sym is not None:
            br.drop(l)
            return sym
    raise ValueError("Invalid Huffman code in lh5 stream")


def read_pt_len(br: BitReader, nn: int, nbit: int, i_special: int):
    n = br.get(nbit)
    if n == 0:
        return br.get(nbit)
    lengths = [0] * nn
    i = 0
    while i < n:
        c = br.get(3)
        if c == 7:
            while br.get(1) == 1:
                c += 1
        lengths[i] = c
        i += 1
        if i == i_special:
            zeros = br.get(2)
            while zeros > 0 and i < nn:
                lengths[i] = 0
                i += 1
                zeros -= 1
    return build_huff_table(lengths)


def read_c_len(br: BitReader, pt_tbl):
    NC = 510
    n = br.get(9)
    if n == 0:
        return br.get(9)
    lengths = [0] * NC
    i = 0
    while i < n:
        c = decode_huff(br, pt_tbl)
        if c <= 2:
            if c == 0:
                cnt = 1
            elif c == 1:
                cnt = br.get(4) + 3
            else:
                cnt = br.get(9) + 20
            while cnt > 0 and i < NC:
                lengths[i] = 0
                i += 1
                cnt -= 1
        else:
            lengths[i] = c - 2
            i += 1
    return build_huff_table(lengths)


def decrunch_lh5(buf: bytes, offset: int = 0) -> bytes:
    orig_size = struct.unpack(">I", buf[offset : offset + 4])[0]
    br = BitReader(buf, offset + 4)
    out = bytearray()
    blocksize = 0
    c_tbl = None
    p_tbl = None
    while len(out) < orig_size:
        if blocksize == 0:
            blocksize = br.get(16)
            pt_tbl = read_pt_len(br, 19, 5, 3)
            c_tbl = read_c_len(br, pt_tbl)
            p_tbl = read_pt_len(br, 14, 4, -1)
        blocksize -= 1
        c = decode_huff(br, c_tbl)
        if c < 256:
            out.append(c)
        else:
            match_len = c - 256 + 3
            p = decode_huff(br, p_tbl)
            if p == 0:
                dist = 1
            elif p == 1:
                dist = 2
            else:
                dist = (1 << (p - 1)) + br.get(p - 1) + 1
            src = len(out) - dist
            for _ in range(match_len):
                out.append(out[src])
                src += 1
    return bytes(out[:orig_size])


def convert_p60a_to_mod(mod: bytes) -> bytes:
    pos = 4 if mod[:4] == b"P60A" else 0
    sample_off = struct.unpack(">H", mod[pos : pos + 2])[0]
    num_pats = mod[pos + 2] & 0x7F
    flags_and_nsmp = mod[pos + 3]
    is_delta = bool(flags_and_nsmp & 0x80)
    is_pack4 = bool(flags_and_nsmp & 0x40)
    num_samples = flags_and_nsmp & 0x1F
    assert not is_pack4, "Expected uncompressed/delta P60A samples"

    p = pos + 4
    samples = []
    smp_ptr = sample_off
    for _ in range(num_samples):
        raw_len = struct.unpack(">h", mod[p : p + 2])[0]
        ft = mod[p + 2] & 0x0F
        vol = mod[p + 3]
        rep_start = struct.unpack(">h", mod[p + 4 : p + 6])[0]
        p += 6
        if raw_len < 0:
            ref = samples[-raw_len - 1]
            length_words = ref["len_words"]
            pcm = ref["pcm"]
        else:
            length_words = raw_len
            nbytes = length_words * 2
            raw_pcm = bytearray(mod[smp_ptr : smp_ptr + nbytes])
            smp_ptr += nbytes
            if is_delta and nbytes >= 2:
                d2 = raw_pcm[0]
                for k in range(1, nbytes):
                    d2 = (d2 - raw_pcm[k]) & 0xFF
                    raw_pcm[k] = d2
            pcm = bytes(raw_pcm)
        samples.append(
            {"len_words": length_words, "ft": ft, "vol": vol, "rep_start": rep_start, "pcm": pcm}
        )
    assert smp_ptr == len(mod), f"Sample data mismatch: {smp_ptr} != {len(mod)}"

    pat_tracks = []
    for _ in range(num_pats):
        pat_tracks.append(struct.unpack(">4H", mod[p : p + 8]))
        p += 8

    order_list = []
    while mod[p] != 0xFF:
        order_list.append(mod[p])
        p += 1
    p += 1
    track_data_base = p

    def decode_track(start_off: int):
        ptr = track_data_base + start_off
        rows = []
        call_cnt = 0
        call_ptr = 0
        rep_cnt = 0
        last_cell = (0, 0, 0)
        while len(rows) < 64:
            if rep_cnt > 0:
                rep_cnt -= 1
                rows.append((0, 0, 0, 0))
                continue
            elif rep_cnt < 0:
                rep_cnt += 1
                b0, b1, b2 = last_cell
            else:
                if call_cnt > 0:
                    call_cnt -= 1
                    b0 = mod[call_ptr]
                    call_ptr += 1
                    if b0 & 0x80:
                        b0 = (~b0) & 0xFF
                        b1 = mod[call_ptr]
                        b2 = mod[call_ptr + 1]
                        rep_cnt = struct.unpack(">b", mod[call_ptr + 2 : call_ptr + 3])[0]
                        call_ptr += 3
                    else:
                        b1 = mod[call_ptr]
                        b2 = mod[call_ptr + 1]
                        call_ptr += 2
                else:
                    b0 = mod[ptr]
                    ptr += 1
                    if b0 == 0x80:
                        call_cnt = mod[ptr]
                        dist = struct.unpack(">H", mod[ptr + 1 : ptr + 3])[0]
                        ptr += 3
                        call_ptr = ptr - dist
                        b0 = mod[call_ptr]
                        call_ptr += 1
                        if b0 & 0x80:
                            b0 = (~b0) & 0xFF
                            b1 = mod[call_ptr]
                            b2 = mod[call_ptr + 1]
                            rep_cnt = struct.unpack(">b", mod[call_ptr + 2 : call_ptr + 3])[0]
                            call_ptr += 3
                        else:
                            b1 = mod[call_ptr]
                            b2 = mod[call_ptr + 1]
                            call_ptr += 2
                    elif b0 & 0x80:
                        b0 = (~b0) & 0xFF
                        b1 = mod[ptr]
                        b2 = mod[ptr + 1]
                        rep_cnt = struct.unpack(">b", mod[ptr + 2 : ptr + 3])[0]
                        ptr += 3
                    else:
                        b1 = mod[ptr]
                        b2 = mod[ptr + 1]
                        ptr += 2
                last_cell = (b0, b1, b2)

            note_idx = (b0 & 0x7E) >> 1
            period = PT_PERIODS[note_idx] if note_idx < len(PT_PERIODS) else 0
            smp = ((b0 & 1) << 4) | (b1 >> 4)
            eff = b1 & 0x0F
            par = b2
            # P60A stores effect 0xA (volume slide) as signed byte where positive
            # subtracts from volume (A0y) and negative adds to volume (Ax0).
            if eff == 0xA and par != 0:
                if par >= 0x80:
                    up = (256 - par) & 0x0F
                    par = up << 4
                else:
                    par = par & 0x0F
            rows.append((smp, period, eff, par))
        return rows

    out = bytearray()
    out += b"Nexus 7 (Andromeda)".ljust(20, b"\x00")
    for i in range(31):
        if i < len(samples):
            s = samples[i]
            name = f"sample {i + 1:02d}".encode().ljust(22, b"\x00")
            len_w = s["len_words"]
            ft = s["ft"] & 0x0F
            vol = min(64, s["vol"])
            if s["rep_start"] >= 0:
                rep_off = s["rep_start"]
                rep_len = max(1, len_w - rep_off)
            else:
                rep_off = 0
                rep_len = 1
            out += name + struct.pack(">HBBHH", len_w, ft, vol, rep_off, rep_len)
        else:
            out += b"\x00" * 22 + struct.pack(">HBBHH", 0, 0, 0, 0, 1)

    out.append(len(order_list))
    out.append(127)
    out += bytes(order_list) + b"\x00" * (128 - len(order_list))
    out += b"M.K."

    for pat in range(num_pats):
        tracks = [decode_track(pat_tracks[pat][ch]) for ch in range(4)]
        for row in range(64):
            for ch in range(4):
                smp, per, eff, par = tracks[ch][row]
                b0 = (smp & 0xF0) | ((per >> 8) & 0x0F)
                b1 = per & 0xFF
                b2 = ((smp & 0x0F) << 4) | (eff & 0x0F)
                b3 = par & 0xFF
                out += bytes([b0, b1, b2, b3])

    for s in samples:
        out += s["pcm"]
    return bytes(out)


def main() -> None:
    if not SRC_EXE.exists():
        sys.exit(f"Missing original binary: {SRC_EXE}")

    UNPACK_DIR.mkdir(parents=True, exist_ok=True)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    exe = SRC_EXE.read_bytes()
    assert struct.unpack(">I", exe[:4])[0] == 0x3F3, "Not an Amiga Hunk executable"
    hunk0 = exe[0x24 : 0x24 + 0xC39CC]

    blobs = [
        ("00_player", 0x00071C),
        ("01_part_000faa", 0x000FAA),
        ("02_part_021ef4", 0x021EF4),
        ("03_part_045ca8", 0x045CA8),
        ("04_part_0728e6", 0x0728E6),
        ("05_part_076dd0", 0x076DD0),
        ("06_part_07fea0", 0x07FEA0),
        ("07_part_08645e", 0x08645E),
        ("08_part_08842c", 0x08842C),
        ("09_part_08a38c", 0x08A38C),
        ("10a_part_08b166", 0x08B166),
        ("10b_part_093c72", 0x08B166 + 0x8B0C),
        ("10c_part_095700", 0x08B166 + 0xA59A),
        ("11_part_0a16c6", 0x0A16C6),
        ("12_part_0a1f34", 0x0A1F34),
        ("13_part_0a2c8e", 0x0A2C8E),
        ("14_part_0a3562", 0x0A3562),
        ("15_part_0c1e06", 0x0C1E06),
    ]

    unpacked = {}
    for name, off in blobs:
        dec = decrunch_lh5(hunk0, off)
        unpacked[name] = dec
        (UNPACK_DIR / f"{name}.bin").write_bytes(dec)

    # Also extract nested compressed block 10d
    raw_10d = hunk0[0x08B166 + 0xDC5A : 0x0A16C6]
    (UNPACK_DIR / "10d_raw_098dc0.bin").write_bytes(raw_10d)
    dec_10d = decrunch_lh5(raw_10d, 0)
    (UNPACK_DIR / "10d_decrunched.bin").write_bytes(dec_10d)

    # 1. Original music (P60A -> standard ProTracker M.K. .mod)
    mod_bytes = convert_p60a_to_mod(unpacked["02_part_021ef4"])
    (ASSETS_DIR / "nexus7.mod").write_bytes(mod_bytes)

    # 2. Shared 2560-entry sine table (hunk1+$b6b88, delta-decoded little-endian i16)
    player = unpacked["00_player"]
    raw_sin = struct.unpack(">2560h", player[0xFB0 : 0xFB0 + 2560 * 2])
    acc = raw_sin[0]
    sin_tbl = [acc]
    for w in raw_sin[1:]:
        acc = (acc + w) & 0xFFFF
        if acc >= 0x8000:
            acc -= 0x10000
        sin_tbl.append(acc)
    (ASSETS_DIR / "sin_lut.bin").write_bytes(struct.pack("<2560h", *sin_tbl))

    # 3. Part 1 (Opening Credits + DLTA animation: 04_part_0728e6 + 01_part_000faa)
    p04 = unpacked["04_part_0728e6"]
    p01 = unpacked["01_part_000faa"]

    # Initial 704x136x4bpp double-buffered planar frames (2 * 0xbb00 = 95,744 bytes)
    (ASSETS_DIR / "part01_init.bin").write_bytes(p04[0x43C0 : 0x43C0 + 2 * 0xBB00])
    # Dual-stream 16-frame DLTA animation (stream0 @ 0x0, stream1 @ 0x22cdc)
    (ASSETS_DIR / "part01_dlta.bin").write_bytes(p01)
    # Exact 39-glyph 32x38 2-bitplane credits font (156 bytes/row * 2 planes * 38 rows)
    (ASSETS_DIR / "part01_font.bin").write_bytes(p04[0x156E : 0x156E + 156 * 2 * 38])
    # Exact 129-entry fade curve (0..128) stored as little-endian u16
    fade_curve = struct.unpack(">129H", p04[0x436 : 0x436 + 258])
    (ASSETS_DIR / "part01_fade_curve.bin").write_bytes(struct.pack("<129H", *fade_curve))
    # Exact 24-bit palettes: 3 text colors (@ 0x916) + 16 background colors (@ 0x922)
    fg_cols = struct.unpack(">3I", p04[0x916 : 0x922])
    bg_cols = struct.unpack(">16I", p04[0x922 : 0x962])
    (ASSETS_DIR / "part01_palettes.bin").write_bytes(struct.pack("<19I", *(fg_cols + bg_cols)))

    # 4. Part 2 (Voxel Landscape Flyover + Andromeda Triangle Logo: 03_part_045ca8)
    p03 = unpacked["03_part_045ca8"][4:]  # skip 4-byte reloc table offset header

    # 512x512 u16 voxel heightmap + shade map (delta-decoded + bit-unshuffled @ 0x001c..0x0092)
    hm = bytearray(p03[0x2658 : 0x82658])
    d0 = hm[0]
    for i in range(1, len(hm)):
        d0 = (d0 + hm[i]) & 0xFF
        hm[i] = d0
    step = 0x20000
    while step >= 1:
        pos = 0
        while pos < 0x80000:
            a1 = pos + step
            a2 = pos + 2 * step
            tmp = hm[a1:a2]
            hm[a1:a2] = hm[a2 : a2 + step]
            hm[a2 : a2 + step] = tmp
            pos += 4 * step
        step >>= 1
    hm_u16 = struct.unpack(">262144H", hm)
    (ASSETS_DIR / "part02_voxel_map.bin").write_bytes(struct.pack("<262144H", *hm_u16))

    # 176x74 x 5bpp planar Andromeda triangle logo (@ 0x82658..0x84624)
    p02_logo = p03[0x82658 : 0x84624]
    (ASSETS_DIR / "part02_logo.bin").write_bytes(p02_logo)

    # 5120-entry 32-bit sine/cosine table (delta-decoded @ 0x1e08)
    sin4k_raw = struct.unpack(">5120I", p03[0x84624 : 0x89624])
    acc32 = sin4k_raw[0]
    sin4k = [acc32]
    for v in sin4k_raw[1:]:
        acc32 = (acc32 + v) & 0xFFFFFFFF
        sin4k.append(acc32)
    (ASSETS_DIR / "part02_sin4k.bin").write_bytes(struct.pack("<5120I", *sin4k))

    # 32-entry 24-bit AGA palette (@ 0x1d88..0x1e08)
    p02_pal = struct.unpack(">32I", p03[0x1D88 : 0x1E08])
    (ASSETS_DIR / "part02_palette.bin").write_bytes(struct.pack("<32I", *p02_pal))

    # 5. Part 3 (256-color 320x256 AGA Title Picture: 05_part_076dd0)
    p05 = unpacked["05_part_076dd0"]
    p03_pal = struct.unpack(">256I", p05[0x0312 : 0x0712])
    (ASSETS_DIR / "part03_palette.bin").write_bytes(struct.pack("<256I", *p03_pal))

    # Convert 8 interleaved bitplanes (40 bytes/plane x 8 planes x 256 rows @ 0x19a0) -> 320x256 chunky u8
    p03_planar = p05[0x19A0 : 0x19A0 + 0x14000]
    p03_pixels = bytearray(320 * 256)
    for y in range(256):
        row_base = y * 320
        for bx in range(40):
            b0 = p03_planar[row_base + 0 * 40 + bx]
            b1 = p03_planar[row_base + 1 * 40 + bx]
            b2 = p03_planar[row_base + 2 * 40 + bx]
            b3 = p03_planar[row_base + 3 * 40 + bx]
            b4 = p03_planar[row_base + 4 * 40 + bx]
            b5 = p03_planar[row_base + 5 * 40 + bx]
            b6 = p03_planar[row_base + 6 * 40 + bx]
            b7 = p03_planar[row_base + 7 * 40 + bx]
            dst_x = bx * 8
            for bit in range(8):
                s = 7 - bit
                p03_pixels[row_base + dst_x + bit] = (
                    ((b0 >> s) & 1)
                    | (((b1 >> s) & 1) << 1)
                    | (((b2 >> s) & 1) << 2)
                    | (((b3 >> s) & 1) << 3)
                    | (((b4 >> s) & 1) << 4)
                    | (((b5 >> s) & 1) << 5)
                    | (((b6 >> s) & 1) << 6)
                    | (((b7 >> s) & 1) << 7)
                )
    (ASSETS_DIR / "part03_title_pixels.bin").write_bytes(p03_pixels)

    # 6. Part 4 (Bouncing Hollow Golden-Ring Sphere: 09_part_08a38c + 06_part_07fea0)
    p06 = unpacked["06_part_07fea0"]
    p09_raw = unpacked["09_part_08a38c"]
    p09_reloc = struct.unpack(">I", p09_raw[:4])[0]
    p09 = p09_raw[4:p09_reloc]

    # Background Layer A: 320x256x2bpp interleaved @ 06_part + 0x0a000
    p04_bg = bytearray(320 * 256)
    for y in range(256):
        src_row = 0x0A000 + y * 80
        dst_row = y * 320
        for bx in range(40):
            b0 = p06[src_row + bx]
            b1 = p06[src_row + 40 + bx]
            for bit in range(8):
                s = 7 - bit
                p04_bg[dst_row + bx * 8 + bit] = ((b0 >> s) & 1) | (((b1 >> s) & 1) << 1)
    (ASSETS_DIR / "part04_bg.bin").write_bytes(p04_bg)

    # Sphere Phong lighting map Layer B: 208x200x4bpp interleaved @ 06_part + 0x0f050
    p04_shade = bytearray(208 * 200)
    for y in range(200):
        src_row = 0x0F050 + y * 104
        dst_row = y * 208
        for bx in range(26):
            b0 = p06[src_row + 0 * 26 + bx]
            b1 = p06[src_row + 1 * 26 + bx]
            b2 = p06[src_row + 2 * 26 + bx]
            b3 = p06[src_row + 3 * 26 + bx]
            for bit in range(8):
                s = 7 - bit
                p04_shade[dst_row + bx * 8 + bit] = (
                    ((b0 >> s) & 1)
                    | (((b1 >> s) & 1) << 1)
                    | (((b2 >> s) & 1) << 2)
                    | (((b3 >> s) & 1) << 3)
                )
    (ASSETS_DIR / "part04_sphere_shade.bin").write_bytes(p04_shade)

    # Extract exact 256-color Copperlist palette from 09_part @ 0x1b2c..0x23b4
    pal_hi = [0] * 256
    pal_lo = [0] * 256
    bank = 0
    loct = 0
    off = 0x1B2C
    while off + 4 <= 0x23B4:
        w0, w1 = struct.unpack(">HH", p09[off : off + 4])
        off += 4
        if w0 == 0x0106:
            bank = (w1 >> 13) & 7
            loct = (w1 >> 9) & 1
        elif 0x0180 <= w0 <= 0x01BE and (w0 & 1) == 0:
            idx = bank * 32 + ((w0 - 0x0180) >> 1)
            if loct == 0:
                pal_hi[idx] = w1
            else:
                pal_lo[idx] = w1
    pal256 = [
        ((((pal_hi[i] >> 8) & 0xF) * 16 + ((pal_lo[i] >> 8) & 0xF)) << 16)
        | ((((pal_hi[i] >> 4) & 0xF) * 16 + ((pal_lo[i] >> 4) & 0xF)) << 8)
        | ((pal_hi[i] & 0xF) * 16 + (pal_lo[i] & 0xF))
        for i in range(256)
    ]
    # Front-ring 16 golden-bronze shades (C=1, B=0..15) + back-ring shade (C=2, B=1) + 4 bg target colors (@ 0x232)
    front_shades = [
        pal256[((lb & 1) << 1) | ((lb & 2) << 2) | ((lb & 4) << 3) | ((lb & 8) << 4) | 1]
        for lb in range(16)
    ]
    back_shade = pal256[0x02 | 0x04]  # B=1, C=2 -> 0x331b07
    bg_target = list(struct.unpack(">4I", p09[0x232 : 0x242]))
    (ASSETS_DIR / "part04_palette.bin").write_bytes(
        struct.pack("<21I", *(front_shades + [back_shade] + bg_target))
    )

    # 7. Part 5 ("GOURAUD PULSE": 07_part_08645e)
    p07_raw = unpacked["07_part_08645e"]
    p07_reloc = struct.unpack(">I", p07_raw[:4])[0]
    p07 = p07_raw[4:p07_reloc]

    # Mesh 1 (torus): 120 verts @ 0x3c28, 240 tris @ 0x3ef8
    m1_verts = struct.unpack(f">{120 * 3}h", p07[0x3C28 : 0x3C28 + 120 * 6])
    m1_faces = struct.unpack(f">{240 * 3}H", p07[0x3EF8 : 0x3EF8 + 240 * 6])
    (ASSETS_DIR / "part05_mesh1_verts.bin").write_bytes(struct.pack(f"<{120 * 3}h", *m1_verts))
    (ASSETS_DIR / "part05_mesh1_faces.bin").write_bytes(struct.pack(f"<{240 * 3}H", *m1_faces))

    # Mesh 2: 233 verts @ 0x2bd4, 463 tris @ 0x314a
    m2_verts = struct.unpack(f">{233 * 3}h", p07[0x2BD4 : 0x2BD4 + 233 * 6])
    m2_faces = struct.unpack(f">{463 * 3}H", p07[0x314A : 0x314A + 463 * 6])
    (ASSETS_DIR / "part05_mesh2_verts.bin").write_bytes(struct.pack(f"<{233 * 3}h", *m2_verts))
    (ASSETS_DIR / "part05_mesh2_faces.bin").write_bytes(struct.pack(f"<{463 * 3}H", *m2_faces))

    # 38-entry 24-bit target palette @ 0x5b46 (4 bg + 31 fiery Gouraud + 3 sprite colors)
    p05_pal = struct.unpack(">38I", p07[0x5B46 : 0x5B46 + 38 * 4])
    (ASSETS_DIR / "part05_palette.bin").write_bytes(struct.pack("<38I", *p05_pal))

    # 3x 64px-wide AGA sprites ("GOURAUD PULSE") @ 0x4d62 -> 192x32 chunky u8 (0..3)
    p05_spr = bytearray(192 * 32)
    for y in range(32):
        for sp in range(3):
            base = 0x4D62 + sp * 0x220 + 16 + y * 16
            pl0 = struct.unpack(">Q", p07[base : base + 8])[0]
            pl1 = struct.unpack(">Q", p07[base + 8 : base + 16])[0]
            for bx in range(64):
                shift = 63 - bx
                p05_spr[y * 192 + sp * 64 + bx] = ((pl0 >> shift) & 1) | (((pl1 >> shift) & 1) << 1)
    (ASSETS_DIR / "part05_sprites.bin").write_bytes(p05_spr)

    # 8. Part 6 (Jagged Crack Shutter Transition: 11_part_0a16c6)
    p11_raw = unpacked["11_part_0a16c6"]
    p11 = p11_raw[4 : struct.unpack(">I", p11_raw[:4])[0]]
    p06_pal = struct.unpack(">32I", p11[0x1104 : 0x1104 + 32 * 4])
    (ASSETS_DIR / "part06_palette.bin").write_bytes(struct.pack("<32I", *p06_pal))

    # 9. Part 7 (6-Beam Volumetric Light-Beam Sphere: 12_part_0a1f34)
    p12_raw = unpacked["12_part_0a1f34"]
    p12 = p12_raw[4 : struct.unpack(">I", p12_raw[:4])[0]]
    p07_pal = struct.unpack(">64I", p12[0x1202 : 0x1202 + 64 * 4])
    (ASSETS_DIR / "part07_palette.bin").write_bytes(struct.pack("<64I", *p07_pal))

    def rgb12_to_24(v: int) -> int:
        r = (v >> 8) & 0xF
        g = (v >> 4) & 0xF
        b = v & 0xF
        return (r * 0x11 << 16) | (g * 0x11 << 8) | (b * 0x11)

    def aga_hilo_to_24(hi: int, lo: int) -> int:
        r = (((hi >> 8) & 0xF) << 4) | ((lo >> 8) & 0xF)
        g = (((hi >> 4) & 0xF) << 4) | ((lo >> 4) & 0xF)
        b = ((hi & 0xF) << 4) | (lo & 0xF)
        return (r << 16) | (g << 8) | b

    # 10. Part 8 ("SHADE CLUSTER": 08_part_08842c + 06_part + 0x0000 fractal background)
    p08 = unpacked["08_part_08842c"]
    cop8 = p08[0x6E20:0x8212]
    # Exact 4 Phase-A 32-color 24-bit palettes:
    #   Palette 0: exact fiery crimson-gold ramp @ 08_part + 0x0298 (31 shades, written by 0x0316!)
    #   Palettes 1..3: exact Copperlist ramps @ cop8 + 0xe52, +0xf56, +0x105a (ice-blue, bronze, lavender-blue)
    p08_pals: list[int] = [0x000000] + list(struct.unpack(">31I", p08[0x0298 : 0x0298 + 31 * 4]))
    for k in range(1, 4):
        off = 0x0D4E + k * 0x104
        hi_c = [0] * 32
        lo_c = [0] * 32
        is_lo = False
        for o in range(off, min(len(cop8), off + 0x104), 4):
            r, v = struct.unpack(">HH", cop8[o : o + 4])
            if r == 0x0106:
                is_lo = bool(v & 0x0200)
            elif 0x0180 <= r <= 0x01BE:
                ci = (r - 0x0180) >> 1
                if is_lo:
                    lo_c[ci] = v
                else:
                    hi_c[ci] = v
        for ci in range(32):
            p08_pals.append(aga_hilo_to_24(hi_c[ci], lo_c[ci]))
    # Exact background sprite palette @ 08_part + 0x0274: 0=#000000, 1=#000030, 2=#100000, 3=#101010
    p08_bg_pal = [
        0x000000,
        struct.unpack(">I", p08[0x0274:0x0278])[0],
        struct.unpack(">I", p08[0x0280:0x0284])[0],
        struct.unpack(">I", p08[0x028C:0x0290])[0],
    ]
    p08_pals.extend(p08_bg_pal)
    (ASSETS_DIR / "part08_palettes.bin").write_bytes(struct.pack(f"<{len(p08_pals)}I", *p08_pals))

    # Part 8 fractal jagged-vein background @ 06_part + 0x0000 (2 non-interleaved 320x256 planes)
    p08_bg = bytearray(320 * 256)
    for y in range(256):
        for x in range(320):
            bi = y * 40 + (x >> 3)
            bit = 7 - (x & 7)
            b0 = (p06[bi] >> bit) & 1
            b1 = (p06[0x2800 + bi] >> bit) & 1
            p08_bg[y * 320 + x] = b0 | (b1 << 1)
    (ASSETS_DIR / "part08_bg.bin").write_bytes(p08_bg)

    # Part 8 Phase A 352x30x2bpp HIRES caption strip ("SHADE / CLUSTER") @ cop8 + 0x0e (44 bytes/plane interleaved)
    p08_cap = bytearray(352 * 30)
    for y in range(30):
        for x in range(352):
            b0 = (cop8[0x0E + y * 88 + (x >> 3)] >> (7 - (x & 7))) & 1
            b1 = (cop8[0x0E + y * 88 + 44 + (x >> 3)] >> (7 - (x & 7))) & 1
            p08_cap[y * 352 + x] = b0 | (b1 << 1)
    (ASSETS_DIR / "part08_caption.bin").write_bytes(p08_cap)

    # Part 8 Phase B ("USE YOUR PERCEPTION TO PENETRATE THE VOID OF YOUR MIND"):
    # 17 (draw_width, advance_width) pairs @ 08_part + 0x0cd4
    p08_pb_widths = struct.unpack(">34H", p08[0x0CD4:0x0D18])
    (ASSETS_DIR / "part08_phaseb_widths.bin").write_bytes(struct.pack("<34H", *p08_pb_widths))
    # 17 glyphs ('acdefhimnoprstuvy'), right-aligned for 68020 BFINS (`bits (dw-1)..0`), 32x15 chunky u8 (0..3)
    p08_pb_font = bytearray(17 * 32 * 15)
    for ci in range(17):
        dw = min(32, p08_pb_widths[ci * 2])
        for y in range(15):
            w0 = struct.unpack(">I", p08[0x6628 + y * 0x88 + ci * 4 : 0x6628 + y * 0x88 + ci * 4 + 4])[0]
            w1 = struct.unpack(">I", p08[0x6628 + y * 0x88 + 0x44 + ci * 4 : 0x6628 + y * 0x88 + 0x44 + ci * 4 + 4])[0]
            for x in range(dw):
                sh = dw - 1 - x
                b0 = (w0 >> sh) & 1
                b1 = (w1 >> sh) & 1
                p08_pb_font[(ci * 15 + y) * 32 + x] = b0 | (b1 << 1)
    (ASSETS_DIR / "part08_phaseb_font.bin").write_bytes(p08_pb_font)

    # 11. Part 9 (16-Frame Motion-Blurred Bicubic Texture Warper: 10a_part_08b166)
    p09_w = unpacked["10a_part_08b166"]
    # 256x256 texture @ 0xd08..0x40d08 (65536 big-endian u32 pre-shifted RGB444 words)
    # In 68k loop: tex_u32 has R at bits 23..16, B at bits 15..8, G at bits 7..0 (mask 0x0f0f00f0 -> R<<8 | G<<4 | B)
    p09_tex_be = struct.unpack(">65536I", p09_w[0x0D08 : 0x0D08 + 0x40000])
    (ASSETS_DIR / "part09_texture.bin").write_bytes(struct.pack("<65536I", *p09_tex_be))
    # 128x32x2bpp "MOTION BLUR" AGA HIRES sprite overlay @ 0x08bc..0x0cbc (2 x 64x32x2bpp)
    p09_spr = bytearray(128 * 32)
    for sp in range(2):
        sbase = 0x08BC + sp * 512
        for y in range(32):
            w0 = struct.unpack(">Q", p09_w[sbase + y * 16 : sbase + y * 16 + 8])[0]
            w1 = struct.unpack(">Q", p09_w[sbase + y * 16 + 8 : sbase + y * 16 + 16])[0]
            for x in range(64):
                b0 = (w0 >> (63 - x)) & 1
                b1 = (w1 >> (63 - x)) & 1
                p09_spr[y * 128 + sp * 64 + x] = b0 | (b1 << 1)
    (ASSETS_DIR / "part09_sprites.bin").write_bytes(p09_spr)

    # 12. Part 10 (3-Beat Synchronized Title Reveal: 10b_part_093c72)
    p10 = unpacked["10b_part_093c72"]
    # Center 320x107x5bpp (non-interleaved, stride 0x10b8 = 40*107 @ 0x1c98)
    p10_center = bytearray(320 * 107)
    for y in range(107):
        for x in range(320):
            byte_i = y * 40 + (x >> 3)
            bit = 7 - (x & 7)
            v = 0
            for pl in range(5):
                if (p10[0x1C98 + pl * 0x10B8 + byte_i] >> bit) & 1:
                    v |= 1 << pl
            p10_center[y * 320 + x] = v
    (ASSETS_DIR / "part10_center.bin").write_bytes(p10_center)

    # Top (0x4d8 & 0x10b8) and Bottom (0xac8 & 0x16a8) HIRES 640x19x2bpp banners
    p10_top = bytearray(640 * 19)
    p10_bot = bytearray(640 * 19)
    for y in range(19):
        for x in range(640):
            bi = y * 80 + (x >> 3)
            bit = 7 - (x & 7)
            t0 = (p10[0x04D8 + bi] >> bit) & 1
            t1 = (p10[0x10B8 + bi] >> bit) & 1
            p10_top[y * 640 + x] = t0 | (t1 << 1)
            b0 = (p10[0x0AC8 + bi] >> bit) & 1
            b1 = (p10[0x16A8 + bi] >> bit) & 1
            p10_bot[y * 640 + x] = b0 | (b1 << 1)
    (ASSETS_DIR / "part10_top.bin").write_bytes(p10_top)
    (ASSETS_DIR / "part10_bot.bin").write_bytes(p10_bot)

    # Center 32-color 24-bit AGA palette (@ 0x278..0x378) + 4-color banner palette (@ 0x1c2)
    c10_hi = [0] * 32
    c10_lo = [0] * 32
    is_lo = False
    for o in range(0x0278, 0x0378, 4):
        r, v = struct.unpack(">HH", p10[o : o + 4])
        if r == 0x0106:
            is_lo = bool(v & 0x0200)
        elif 0x0180 <= r <= 0x01BE:
            ci = (r - 0x0180) >> 1
            if is_lo:
                c10_lo[ci] = v
            else:
                c10_hi[ci] = v
    p10_pal = [aga_hilo_to_24(c10_hi[i], c10_lo[i]) for i in range(32)]
    b10_w = struct.unpack(">6H", p10[0x1C2:0x1CE])
    # Index 0 is dark blue-black #000033 (0003/0003), indices 1..3 use b10_w[0..2] hi + b10_w[3..5] lo
    p10_pal.append(aga_hilo_to_24(0x0003, 0x0003))
    p10_pal.append(aga_hilo_to_24(b10_w[0], b10_w[3]))
    p10_pal.append(aga_hilo_to_24(b10_w[1], b10_w[4]))
    p10_pal.append(aga_hilo_to_24(b10_w[2], b10_w[5]))
    (ASSETS_DIR / "part10_palettes.bin").write_bytes(struct.pack("<36I", *p10_pal))

    # 13. Part 11 (32-Shade 3D Morphing Quads + 256-col Textured Phong Sphere: 10c + 10d)
    p11c = unpacked["10c_part_095700"]
    c11_hi = [0] * 32
    c11_lo = [0] * 32
    is_lo = False
    for o in range(0x95B0, 0x970C, 4):
        r, v = struct.unpack(">HH", p11c[o : o + 4])
        if r == 0x0106:
            is_lo = bool(v & 0x0200)
        elif 0x0180 <= r <= 0x01BE:
            ci = (r - 0x0180) >> 1
            if is_lo:
                c11_lo[ci] = v
            else:
                c11_hi[ci] = v
    p11a_pal = [aga_hilo_to_24(c11_hi[i], c11_lo[i]) for i in range(32)]
    (ASSETS_DIR / "part11a_palette.bin").write_bytes(struct.pack("<32I", *p11a_pal))
    # Full 10c_part code/data segment (38,816 bytes): all 4 room/staircase meshes, 21 Bezier splines,
    # 256-entry Bezier basis table, 40-vert lamp geometry, 30-face table, and 32-shade lamp palette
    p11c_rel = struct.unpack(">I", p11c[:4])[0]
    (ASSETS_DIR / "part11a_data.bin").write_bytes(p11c[4:p11c_rel])

    p11d = dec_10d
    # 128x128 4-bitplane (16-color) Celtic swirl texture @ 0xf758..0x1f758 (4 bytes/pixel u32)
    p11b_tex = bytearray(128 * 128)
    for i in range(128 * 128):
        b0, b1, b2, b3 = p11d[0x0F758 + i * 4 : 0x0F758 + i * 4 + 4]
        p11b_tex[i] = (b3 & 1) | ((b2 & 1) << 1) | ((b1 & 1) << 2) | ((b0 & 1) << 3)
    (ASSETS_DIR / "part11b_texture.bin").write_bytes(p11b_tex)

    # 320x256x2bpp burgundy cloud nebula background @ 0x6eaa (exact 44-byte row stride! plane1 @ +0x3498)
    p11b_bg = bytearray(320 * 256)
    for y in range(256):
        for x in range(320):
            bi = y * 44 + (x >> 3)
            bit = 7 - (x & 7)
            b0 = (p11d[0x6EAA + bi] >> bit) & 1
            b1 = (p11d[0x6EAA + 0x3498 + bi] >> bit) & 1
            p11b_bg[y * 320 + x] = b0 | (b1 << 1)
    (ASSETS_DIR / "part11b_bg.bin").write_bytes(p11b_bg)

    # Exact initial 32-color silver palette (@ 0x0c36/0x0c76) + target 32-color Celtic swirl palette
    # (@ 0x0cb6/0x0cf6) + 4-color burgundy nebula bg (@ 0x0bea/0x0bf0) = 68 u32s
    s0_hi = struct.unpack(">32H", p11d[0x0C36:0x0C76])
    s0_lo = struct.unpack(">32H", p11d[0x0C76:0x0CB6])
    sw_hi = struct.unpack(">32H", p11d[0x0CB6:0x0CF6])
    sw_lo = struct.unpack(">32H", p11d[0x0CF6:0x0D36])
    bg11_hi = struct.unpack(">3H", p11d[0x0BEA:0x0BF0])
    bg11_lo = struct.unpack(">3H", p11d[0x0BF0:0x0BF6])
    p11b_pals = [aga_hilo_to_24(h, l) for h, l in zip(s0_hi, s0_lo)]
    p11b_pals.extend(aga_hilo_to_24(h, l) for h, l in zip(sw_hi, sw_lo))
    p11b_pals.append(0x000000)
    p11b_pals.extend(aga_hilo_to_24(h, l) for h, l in zip(bg11_hi, bg11_lo))
    (ASSETS_DIR / "part11b_palettes.bin").write_bytes(struct.pack("<68I", *p11b_pals))

    # 256x208 3-bitplane Phong sphere lighting map @ 0x1de8 (3 planes x 0x1a00)
    p11b_sphere = bytearray(256 * 208)
    for y in range(208):
        for x in range(256):
            bi = y * 32 + (x >> 3)
            bit = 7 - (x & 7)
            v = 0
            for pl in range(3):
                if (p11d[0x1DE8 + pl * 0x1A00 + bi] >> bit) & 1:
                    v |= 1 << pl
            p11b_sphere[y * 256 + x] = v
    (ASSETS_DIR / "part11b_sphere.bin").write_bytes(p11b_sphere)

    # Exact 104x104 Q8.8 (u, v) sphere UV table unpacked verbatim from 10d @ 0xd518..0xf758 (0x06ea..0x07c8)
    rt11 = [0] * 53
    last_nz = 0
    for row_i in range(52):
        d1 = -103 + row_i * 2
        d7 = 4
        for d0 in range(-103, 105, 2):
            if d0 * d0 + d1 * d1 >= 0x2A40:
                d7 -= 1
                if d7 == 0:
                    rt11[row_i] += 1
                    last_nz = row_i + 1
                    d7 = 4
            else:
                d7 = 4
    uv_runs = []
    ri = 0
    rem_rows = 52
    while ri < last_nz:
        d0 = rt11[ri]
        cnt = 0
        while ri < last_nz and rt11[ri] == d0:
            cnt += 1
            ri += 1
        rem_rows -= cnt
        uv_runs.append((d0 + 6, cnt))
    uv_runs.append((6, rem_rows))
    uv_off = 0xD518
    uv_grid = [(-32768, -32768)] * (104 * 104)
    ry = 0
    for d5, cnt in uv_runs:
        half_w = (32 - d5) * 2
        x_start = 52 - half_w
        for _ in range(cnt):
            left_pairs = []
            for k in range(half_w):
                u_val, v_val = struct.unpack(">hh", p11d[uv_off : uv_off + 4])
                uv_off += 4
                left_pairs.append((u_val, v_val))
                nu = -32768 if u_val == -32768 else -u_val
                nv = -32768 if v_val == -32768 else -v_val
                uv_grid[ry * 104 + x_start + k] = (u_val, v_val)
                uv_grid[(103 - ry) * 104 + x_start + k] = (u_val, nv)
            for k in range(half_w):
                u_val, v_val = left_pairs[half_w - 1 - k]
                nu = -32768 if u_val == -32768 else -u_val
                nv = -32768 if v_val == -32768 else -v_val
                uv_grid[ry * 104 + 52 + k] = (nu, v_val)
                uv_grid[(103 - ry) * 104 + 52 + k] = (nu, nv)
            ry += 1
    assert uv_off == 0xF758, f"Expected UV end 0xf758, got 0x{uv_off:x}"
    uv_flat = [val for pair in uv_grid for val in pair]
    (ASSETS_DIR / "part11b_uv.bin").write_bytes(struct.pack("<21632h", *uv_flat))
    # Exact 352x306 Bitplane-1 environment reflection map @ 0xA080..0xD518 (13,464 bytes, unpacked to 53,856 2-bit pairs in 10d @ 0x08ac)
    (ASSETS_DIR / "part11b_env.bin").write_bytes(p11d[0xA080:0xD518])

    # 14. Part 12 (7-Bitplane Real-Time Neon Plasma Zoomer: 13_part_0a2c8e)
    p12_pl = unpacked["13_part_0a2c8e"]
    # Dual 16-entry RGB12 palette ramps @ 0x8d6 & 0x8f6 -> 32 x 24-bit RGB
    r12_raw = struct.unpack(">32H", p12_pl[0x08D6:0x0916])
    r12_24 = [rgb12_to_24(v) for v in r12_raw]
    (ASSETS_DIR / "part12_ramps.bin").write_bytes(struct.pack("<32I", *r12_24))
    # 2x 64px-wide AGA sprites @ 0xab0 & 0xcd0 (32 visible rows, skip 16-byte header)
    p12_spr = bytearray(128 * 32)
    for y in range(32):
        for sp in range(2):
            base = 0x0AB0 + sp * 0x220 + 16 + y * 16
            pl0 = struct.unpack(">Q", p12_pl[base : base + 8])[0]
            pl1 = struct.unpack(">Q", p12_pl[base + 8 : base + 16])[0]
            for bx in range(64):
                sh = 63 - bx
                p12_spr[y * 128 + sp * 64 + bx] = ((pl0 >> sh) & 1) | (((pl1 >> sh) & 1) << 1)
    (ASSETS_DIR / "part12_sprites.bin").write_bytes(p12_spr)

    # 15. Part 13 (Raytraced Scroller: 14_part_0a3562)
    p13 = unpacked["14_part_0a3562"]
    # Full 32-color 24-bit AGA palette @ 0x430C..0x4414:
    #   0..15  (p5=0): darker silver-blue extruded vertical walls
    #   16..31 (p5=1): brighter silver-blue lit top surface of the 3D letters
    c13_hi = [0] * 32
    c13_lo = [0] * 32
    is_lo = False
    for o in range(0x430C, 0x4414, 4):
        r, v = struct.unpack(">HH", p13[o : o + 4])
        if r == 0x0106:
            is_lo = bool(v & 0x0200)
        elif 0x0180 <= r <= 0x01BE:
            ci = (r - 0x0180) >> 1
            if is_lo:
                c13_lo[ci] = v
            else:
                c13_hi[ci] = v
    p13_pal = [aga_hilo_to_24(c13_hi[i], c13_lo[i]) for i in range(32)]
    (ASSETS_DIR / "part13_palette.bin").write_bytes(struct.pack("<32I", *p13_pal))

    # 16 frames of 352x96x4bpp raytraced background @ 0x4434 (packed 2px/byte nibbles = 270,336 bytes)
    p13_frames = bytearray(16 * 96 * 176)
    for fr in range(16):
        fbase = 0x4434 + fr * 0x4200
        out_base = fr * 96 * 176
        for y in range(96):
            for xpair in range(176):
                x0 = xpair * 2
                x1 = x0 + 1
                bi0 = y * 44 + (x0 >> 3)
                bit0 = 7 - (x0 & 7)
                bit1 = 7 - (x1 & 7)
                v0 = 0
                v1 = 0
                for pl in range(4):
                    b = p13[fbase + pl * 0x1080 + bi0]
                    if (b >> bit0) & 1:
                        v0 |= 1 << pl
                    if (b >> bit1) & 1:
                        v1 |= 1 << pl
                p13_frames[out_base + y * 176 + xpair] = (v0 << 4) | v1
    (ASSETS_DIR / "part13_frames.bin").write_bytes(p13_frames)

    # Exact raw 2D vector font polygons @ 0x08d6..0x0f26 (808 i16s) + 30 char widths @ 0x0f7c..0x0fb8
    vfont_n = (0x0F26 - 0x08D6) // 2
    vfont_words = struct.unpack(f">{vfont_n}h", p13[0x08D6:0x0F26])
    (ASSETS_DIR / "part13_vfont.bin").write_bytes(struct.pack(f"<{vfont_n}h", *vfont_words))
    w13 = struct.unpack(">30H", p13[0x0F7C : 0x0F7C + 60])
    (ASSETS_DIR / "part13_widths.bin").write_bytes(struct.pack("<30H", *w13))
    st13 = p13[0x06B4:0x0754].split(b"\x00")[0]
    (ASSETS_DIR / "part13_scrolltext.bin").write_bytes(st13)

    # 16. Part 14 (End Screen: "nexus 7 / andromeda / in mcmxciv" + Andromeda Triangle: 15_part_0c1e06)
    p14 = unpacked["15_part_0c1e06"]
    p14_widths = struct.unpack(">28H", p14[0x3F58 : 0x3F58 + 56])
    (ASSETS_DIR / "part14_widths.bin").write_bytes(struct.pack("<28H", *p14_widths))
    # 28 glyphs ('abcdefghijklmnopqrstuvwxyz.7'), right-aligned for 68020 BFINS (`bits (dw-1)..0`), 32x15 chunky u8 (0..3)
    p14_glyphs = bytearray(28 * 32 * 15)
    for ci in range(28):
        dw = min(32, p14_widths[ci])
        for y in range(15):
            w0 = struct.unpack(">I", p14[0x4B28 + y * 0xE0 + ci * 4 : 0x4B28 + y * 0xE0 + ci * 4 + 4])[0]
            w1 = struct.unpack(">I", p14[0x4B28 + y * 0xE0 + 0x70 + ci * 4 : 0x4B28 + y * 0xE0 + 0x70 + ci * 4 + 4])[0]
            for x in range(dw):
                sh = dw - 1 - x
                b0 = (w0 >> sh) & 1
                b1 = (w1 >> sh) & 1
                p14_glyphs[(ci * 15 + y) * 32 + x] = b0 | (b1 << 1)
    (ASSETS_DIR / "part14_font.bin").write_bytes(p14_glyphs)
    # Full 36-entry 24-bit palette: 32 beam/shadow blues @ 0x3e86..0x3f06 + 4 text shades @ 0x3f06..0x3f16
    p14_pal = struct.unpack(">36I", p14[0x3E86:0x3F16])
    (ASSETS_DIR / "part14_palette.bin").write_bytes(struct.pack("<36I", *p14_pal))
    p14_tri = struct.unpack(">16h", p14[0x3E5E:0x3E7E])
    (ASSETS_DIR / "part14_triangle.bin").write_bytes(struct.pack("<16h", *p14_tri))
    # Flying 3D Andromeda triangle intro ($27:2E..$27:3E): 75-color 24-bit blue ramp @ 0x41f6..0x4322 + 12 3D verts @ 0x48f4..0x493c
    p14_fly_ramp = []
    for i in range(75):
        hi, lo = struct.unpack(">HH", p14[0x41F6 + i * 4 : 0x41FA + i * 4])
        p14_fly_ramp.append(aga_hilo_to_24(hi, lo))
    (ASSETS_DIR / "part14_fly_ramp.bin").write_bytes(struct.pack("<75I", *p14_fly_ramp))
    p14_fly_verts = struct.unpack(">36h", p14[0x48F4:0x493C])
    (ASSETS_DIR / "part14_fly_verts.bin").write_bytes(struct.pack("<36h", *p14_fly_verts))

    print(f"Extracted all assets from {SRC_EXE.name} into {ASSETS_DIR}/:")
    print(f"  nexus7.mod             : {len(mod_bytes):7d} bytes (exact P60A -> ProTracker M.K.)")
    print(f"  sin_lut.bin            : {2560 * 2:7d} bytes (exact 2560-entry i16 sine LUT)")
    print(f"  part01_init.bin        : {2 * 0xBB00:7d} bytes (704x136x4bpp x2 initial frames)")
    print(f"  part01_dlta.bin        : {len(p01):7d} bytes (16-frame dual-stream DLTA anim)")
    print(f"  part01_font.bin        : {156 * 2 * 38:7d} bytes (39 glyphs, 32x38x2bpp)")
    print(f"  part01_fade_curve.bin  : {129 * 2:7d} bytes (129-step ease curve)")
    print(f"  part01_palettes.bin    : {19 * 4:7d} bytes (fg={tuple(hex(c) for c in fg_cols)}, bg[15]={hex(bg_cols[15])})")
    print(f"  part02_voxel_map.bin   : {len(hm):7d} bytes (512x512 u16 height+shade voxel map)")
    print(f"  part02_logo.bin        : {len(p02_logo):7d} bytes (176x74x5bpp Andromeda triangle logo)")
    print(f"  part02_sin4k.bin       : {5120 * 4:7d} bytes (5120-entry i32 camera sine/cos LUT)")
    print(f"  part02_palette.bin     : {32 * 4:7d} bytes (32x 24-bit AGA palette, voxel={hex(p02_pal[0])})")
    print(f"  part03_title_pixels.bin: {len(p03_pixels):7d} bytes (320x256x8bpp Nexus 7 title artwork)")
    print(f"  part03_palette.bin     : {256 * 4:7d} bytes (256x 24-bit AGA palette)")
    print(f"  part04_bg.bin          : {len(p04_bg):7d} bytes (320x256x2bpp starry nebula background)")
    print(f"  part04_sphere_shade.bin: {len(p04_shade):7d} bytes (208x200x4bpp Phong sphere shade map)")
    print(f"  part04_palette.bin     : {21 * 4:7d} bytes (16 front gold + back {hex(back_shade)} + 4 bg)")
    print(f"  part05_mesh1           : 120 verts, 240 tris (Gouraud torus)")
    print(f"  part05_mesh2           : 233 verts, 463 tris (Gouraud object 2)")
    print(f"  part05_palette.bin     : {38 * 4:7d} bytes (4 bg + 31 fiery Gouraud + 3 sprite)")
    print(f"  part05_sprites.bin     : {len(p05_spr):7d} bytes (192x32x2bpp 'GOURAUD PULSE' sprites)")
    print(f"  part06_palette.bin     : {32 * 4:7d} bytes (32x 24-bit jagged crack shutter palette)")
    print(f"  part07_palette.bin     : {64 * 4:7d} bytes (64x 24-bit volumetric light-beam palette)")
    print(f"  part08_palettes.bin    : {len(p08_pals) * 4:7d} bytes (4x32 Phase A + 12 Phase B 24-bit palettes)")
    print(f"  part08_caption.bin     : {len(p08_cap):7d} bytes (352x30x2bpp Phase A caption strip)")
    print(f"  part09_texture.bin     : {65536 * 4:7d} bytes (256x256 RGB444 bicubic warp texture)")
    print(f"  part10_center/top/bot  : {len(p10_center)}/{len(p10_top)}/{len(p10_bot)} bytes (3-beat reveal card)")
    print(f"  part11a_palette.bin    : {32 * 4:7d} bytes (32x 24-bit ice-blue-to-white Gouraud palette)")
    print(f"  part11b_tex/sphere     : {0x10000}/{len(p11b_sphere)} bytes (256x256 tex + 256x208 Phong sphere)")
    print(f"  part12_ramps/sprites   : {32 * 4}/{len(p12_spr)} bytes (2x16 neon ramps + 128x32 sprites)")
    print(f"  part13_frames/vfont    : {len(p13_frames)}/{vfont_n * 2} bytes (16x 352x96 raytraced + 2D vector font)")
    print(f"  part14_font/pal/tri    : {len(p14_glyphs)} bytes (28x 32x15 end font + Andromeda triangle)")


if __name__ == "__main__":
    main()
