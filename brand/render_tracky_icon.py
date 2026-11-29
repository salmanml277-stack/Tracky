"""Render Tracky's high-contrast coin-and-momentum app icon without external packages."""
import struct
import zlib

SIZE = 1024
SCALE = 2
S = SIZE * SCALE
BG_TOP = (13, 24, 34)
BG_BOTTOM = (14, 15, 22)
MINT = (82, 226, 197)
CYAN = (69, 177, 240)
CORAL = (255, 111, 101)
WHITE = (247, 249, 252)
INK = (18, 23, 31)
pixels = bytearray(S * S * 3)


def paint(x, y, color):
    if 0 <= x < S and 0 <= y < S:
        offset = (y * S + x) * 3
        pixels[offset:offset + 3] = bytes(color)


def rect(x1, y1, x2, y2, color):
    for y in range(max(0, y1), min(S, y2)):
        for x in range(max(0, x1), min(S, x2)):
            paint(x, y, color)


def disk(cx, cy, radius, color):
    r2 = radius * radius
    for y in range(max(0, cy - radius), min(S, cy + radius + 1)):
        dy = y - cy
        span = int(max(0, r2 - dy * dy) ** 0.5)
        for x in range(max(0, cx - span), min(S, cx + span + 1)):
            paint(x, y, color)


def stroke(x1, y1, x2, y2, width, color):
    dx, dy = x2 - x1, y2 - y1
    steps = max(abs(dx), abs(dy))
    for step in range(steps + 1):
        ratio = step / max(1, steps)
        disk(round(x1 + dx * ratio), round(y1 + dy * ratio), width // 2, color)


# Subtle vertical background gradient.
for y in range(S):
    ratio = y / max(1, S - 1)
    row = tuple(round(BG_TOP[i] * (1 - ratio) + BG_BOTTOM[i] * ratio) for i in range(3))
    start = y * S * 3
    pixels[start:start + S * 3] = bytes(row) * S

# A thick coin ring with a mint-to-cyan face and a small coral orbit marker.
cx, cy = 512 * SCALE, 512 * SCALE
outer, inner = 322 * SCALE, 244 * SCALE
for y in range(cy - outer, cy + outer + 1):
    dy = y - cy
    span = int(max(0, outer * outer - dy * dy) ** 0.5)
    for x in range(max(0, cx - span), min(S, cx + span + 1)):
        distance2 = (x - cx) ** 2 + dy * dy
        if inner * inner <= distance2 <= outer * outer:
            ratio = (y - (cy - outer)) / (2 * outer)
            color = tuple(round(MINT[i] * (1 - ratio) + CYAN[i] * ratio) for i in range(3))
            paint(x, y, color)
disk(cx, cy, inner - 2, INK)

# Three rising bars and an upward route: spend tracking with a sense of progress.
rect(350 * SCALE, 570 * SCALE, 430 * SCALE, 680 * SCALE, (40, 116, 130))
rect(455 * SCALE, 500 * SCALE, 535 * SCALE, 680 * SCALE, (50, 164, 171))
rect(560 * SCALE, 430 * SCALE, 640 * SCALE, 680 * SCALE, (68, 202, 189))
stroke(340 * SCALE, 550 * SCALE, 455 * SCALE, 448 * SCALE, 25 * SCALE, WHITE)
stroke(455 * SCALE, 448 * SCALE, 548 * SCALE, 485 * SCALE, 25 * SCALE, WHITE)
stroke(548 * SCALE, 485 * SCALE, 687 * SCALE, 345 * SCALE, 25 * SCALE, WHITE)
stroke(687 * SCALE, 345 * SCALE, 620 * SCALE, 355 * SCALE, 23 * SCALE, WHITE)
stroke(687 * SCALE, 345 * SCALE, 676 * SCALE, 414 * SCALE, 23 * SCALE, WHITE)
disk(702 * SCALE, 318 * SCALE, 24 * SCALE, CORAL)

# Downsample for a clean 1024 px PNG.
raw = bytearray()
for y in range(SIZE):
    raw.append(0)
    for x in range(SIZE):
        samples = [pixels[((2*y+dy)*S + 2*x+dx)*3:((2*y+dy)*S + 2*x+dx)*3+3]
                   for dy in range(2) for dx in range(2)]
        raw.extend(sum(sample[channel] for sample in samples) // 4 for channel in range(3))


def chunk(kind, data):
    body = kind + data
    return struct.pack('>I', len(data)) + body + struct.pack('>I', zlib.crc32(body) & 0xffffffff)


png = b'\x89PNG\r\n\x1a\n'
png += chunk(b'IHDR', struct.pack('>2I5B', SIZE, SIZE, 8, 2, 0, 0, 0))
png += chunk(b'IDAT', zlib.compress(raw, 9))
png += chunk(b'IEND', b'')
with open('assets/tracky-icon.png', 'wb') as icon_file:
    icon_file.write(png)
