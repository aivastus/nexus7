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


if __name__ == "__main__":
    main()
