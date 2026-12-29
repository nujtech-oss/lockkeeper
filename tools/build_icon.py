# Copyright 2026 Nujtech
# SPDX-License-Identifier: Apache-2.0
#
# Draws the Lockkeeper icon: a hand-inked canal lock at night. A heavy brass padlock hangs on
# the lock gate in a dashed halo (your keys, kept), a lit lantern on the lock wall, a balance beam,
# dark water below and a thin moon overhead (a nod to Halflight). Same ink-and-grain method as
# Halflight and Lamplighter.
# usage: python3 tools/build_icon.py images
import sys, math, numpy as np
from PIL import Image, ImageDraw, ImageFilter

D = sys.argv[1].rstrip('/') + '/'; S = 4; N = 512 * S
rng = np.random.default_rng(1208)

def hexc(h): return np.array([int(h[i:i+2], 16) for i in (1, 3, 5)], np.float32)
def smooth(cells, amp, seed=None):
    r = rng if seed is None else np.random.default_rng(seed)
    g = r.standard_normal((cells, cells)).astype(np.float32)
    g = (g - g.min()) / (g.max() - g.min()) * 255
    im = Image.fromarray(g.astype(np.uint8)).resize((N, N), Image.BICUBIC)
    return (np.asarray(im, np.float32) / 255 - .5) * 2 * amp

yy, xx = np.mgrid[0:N, 0:N].astype(np.float32) / S
DX = smooth(22, 2.4) + smooth(80, .8); DY = smooth(22, 2.4) + smooth(80, .8)
X, Y = xx + DX, yy + DY   # wobbly coordinates for "cut paper" edges

canvas = np.zeros((N, N, 3), np.float32)
def lay(mask, color, a=1.0):
    m = np.clip(mask, 0, 1)[..., None] * a
    c = hexc(color) if isinstance(color, str) else color
    canvas[:] = canvas * (1 - m) + c * m
def L(): return Image.new('L', (N, N), 0)
def arr(im): return np.asarray(im, np.float32) / 255
def P(x, y): return (x * S, y * S)

def stroke(d, pts, w0, w1=None, jit=.6, taper=True):
    """Variable-width hand stroke through pts (512 units)."""
    w1 = w0 if w1 is None else w1
    pts = np.array(pts, np.float32)
    seg = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
    n = max(8, int(seg[-1] / 2)); t = np.linspace(0, seg[-1], n)
    x = np.interp(t, seg, pts[:, 0]); y = np.interp(t, seg, pts[:, 1])
    ph = rng.uniform(0, 6.28, 3); u = t / seg[-1]
    x += jit * np.sin(u * 7 + ph[0]); y += jit * np.sin(u * 9 + ph[1])
    w = (w0 + (w1 - w0) * u) * (1 + .16 * np.sin(u * 11 + ph[2]))
    if taper: w *= np.clip(np.minimum(u, 1 - u) * 6 + .25, 0, 1)
    tx = np.gradient(x); ty = np.gradient(y); l = np.hypot(tx, ty) + 1e-6
    nx, ny = -ty / l, tx / l
    left = [P(a + b * c / 2, e + f * c / 2) for a, b, e, f, c in zip(x, nx, y, ny, w)]
    right = [P(a - b * c / 2, e - f * c / 2) for a, b, e, f, c in zip(x, nx, y, ny, w)]
    d.polygon(left + right[::-1], fill=255)
def dot(d, x, y, r): d.ellipse([P(x - r, y - r), P(x + r, y + r)], fill=255)
def poly(pts):
    m = L(); ImageDraw.Draw(m).polygon([P(*p) for p in pts], fill=255)
    return np.asarray(m.filter(ImageFilter.GaussianBlur(1.2)), np.float32) / 255


def glow(cx, cy, r, color, a, sy=1.0):
    g = np.clip(1 - np.hypot(xx - cx, (yy - cy) / sy) / r, 0, 1) ** 2.2
    lay(g, color, a)
def rect(x0, y0, x1, y1):
    return poly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])
INK = '#141b28'

# ---------- night sky: deep ink-teal at the top, slate, then a low warm band
HZ = 300
gy = np.clip(yy / HZ, 0, 1)[..., None]
top, mid, low = hexc('#18212f'), hexc('#2f4058'), hexc('#b9826a')
canvas[:] = np.where(gy < .7, top * (1 - gy / .7) + mid * (gy / .7), mid * (1 - (gy - .7) / .3) + low * ((gy - .7) / .3))

m = L(); d = ImageDraw.Draw(m)
for _ in range(80):
    x, y = rng.uniform(8, 504), rng.uniform(8, 230)
    if y < rng.uniform(0, 240): dot(d, x, y, rng.choice([.8, 1.1, 1.5, 2.0], p=[.45, .3, .17, .08]))
lay(arr(m), '#cfe0f2', .7)
ms = L(); ds = ImageDraw.Draw(ms)
def sparkle(x, y, s):
    stroke(ds, [(x - s, y), (x, y), (x + s, y)], s * .3, jit=.2)
    stroke(ds, [(x, y - s * 1.3), (x, y), (x, y + s * 1.3)], s * .3, jit=.2)
for x, y, s in [(64, 62, 9), (300, 40, 6), (470, 170, 5)]: sparkle(x, y, s)
lay(arr(ms), '#ecd59a', 1)

mcx, mcy, mr = 418, 84, 28
moon = ((X - mcx) ** 2 + (Y - mcy) ** 2 < mr * mr) & ((X - mcx - 12) ** 2 + (Y - mcy + 7) ** 2 > (mr - 2) ** 2)
lay(moon.astype(np.float32), '#f3d6bb', 1)
m = L(); d = ImageDraw.Draw(m)
aa = np.linspace(1.2, 5.2, 60); stroke(d, list(zip(mcx + mr * np.cos(aa), mcy + mr * np.sin(aa))), 1.3, 2.2, jit=.4)
lay(arr(m), '#6d5a66', .6)

# far bank and trees, cut paper
ridge = HZ - 4 + 5 * np.sin(xx / 47) + 3 * np.sin(xx / 17 + .7)
lay((Y > ridge).astype(np.float32), '#26303f', 1)

# ---------- lock walls: dressed stone on both sides, hatched on the shadow faces
WL, WR, TOP, WATER = 128, 384, 258, 384
for x0, x1 in [(0, WL), (WR, 512)]:
    lay(rect(x0, TOP, x1, WATER), '#3b4556', 1)
    lay(rect(x0, TOP - 12, x1, TOP + 4), '#56606f', 1)           # coping
    m = L(); d = ImageDraw.Draw(m)
    for row, yv in enumerate(np.arange(TOP + 4, WATER, 22)):
        stroke(d, [(x0, yv), (x1, yv + rng.uniform(-1, 1))], 1.6, jit=.5, taper=False)
        off = 0 if row % 2 else 20
        for xv in np.arange(x0 + off, x1, 40):
            stroke(d, [(xv, yv), (xv + rng.uniform(-1, 1), yv + 22)], 1.4, jit=.3, taper=False)
    stroke(d, [(x0, TOP - 12), (x1, TOP - 12)], 2.2, jit=.5, taper=False)
    lay(arr(m), INK, .75)
    m = L(); d = ImageDraw.Draw(m)
    for o in np.arange(x0 + 4, x1, 6):
        stroke(d, [(o, WATER - 2), (o + 9, WATER - 30)], .9, jit=.2)
    lay(arr(m), '#1d2433', .35)

# ---------- the gate: planks, iron bands, walkway rail
GT, GB = 236, WATER + 6
lay(rect(WL, GT, WR, GB), '#4a3a32', 1)
m = L(); d = ImageDraw.Draw(m)
for xv in np.arange(WL + 22, WR, 23):
    stroke(d, [(xv, GT + 2), (xv + rng.uniform(-1, 1), GB)], 1.6, jit=.5, taper=False)
lay(arr(m), '#221a19', .8)
m = L(); d = ImageDraw.Draw(m)
for o in np.arange(GT + 6, GB, 5):                            # wood grain
    if rng.uniform() < .55:
        xs = rng.uniform(WL, WR - 40); stroke(d, [(xs, o), (xs + rng.uniform(20, 60), o + rng.uniform(-1, 1))], .7, jit=.3)
lay(arr(m), '#6b5446', .5)
for yb in (262, 352):
    lay(rect(WL, yb - 6, WR, yb + 6), '#262833', 1)
    m = L(); d = ImageDraw.Draw(m)
    for xv in np.arange(WL + 14, WR, 30): dot(d, xv, yb, 2.2)
    lay(arr(m), '#8d8a86', .8)
lay(rect(WL - 6, GT - 10, WR + 6, GT + 2), '#2b2223', 1)       # cap beam
m = L(); d = ImageDraw.Draw(m)                                   # walkway rail
for xv in np.arange(WL + 4, WR, 42): stroke(d, [(xv, GT - 8), (xv, GT - 36)], 3, jit=.3, taper=False)
stroke(d, [(WL, GT - 36), (WR, GT - 36)], 3.4, jit=.6, taper=False)
lay(arr(m), INK, 1)
# balance beam reaching out over the right wall
lay(poly([(WR - 6, GT - 12), (512, GT - 46), (512, GT - 28), (WR - 6, GT + 4)]), '#2b2223', 1)
m = L(); d = ImageDraw.Draw(m)
stroke(d, [(WR, GT - 9), (510, GT - 41)], 1.2, jit=.3); lay(arr(m), '#7d6656', .6)

# ---------- lantern on the left wall
lx, lb = 62, TOP - 12
glow(lx, lb - 96, 130, '#ffcf8a', .5); glow(lx, lb - 96, 46, '#fff1c9', .55)
lay(poly([(lx - 4, lb), (lx - 3, lb - 74), (lx + 3, lb - 74), (lx + 4, lb)]), INK, 1)
gl = poly([(lx - 13, lb - 112), (lx + 13, lb - 112), (lx + 9, lb - 78), (lx - 9, lb - 78)])
rr = np.clip(np.hypot(xx - lx, yy - (lb - 95)) / 20, 0, 1)[..., None]
canvas[:] = canvas * (1 - gl[..., None]) + (hexc('#fff3cf') * (1 - rr) + hexc('#f0a557') * rr) * gl[..., None]
m = L(); d = ImageDraw.Draw(m)
stroke(d, [(lx - 13, lb - 112), (lx - 9, lb - 78)], 2, jit=.2, taper=False)
stroke(d, [(lx + 13, lb - 112), (lx + 9, lb - 78)], 2, jit=.2, taper=False)
stroke(d, [(lx - 11, lb - 78), (lx + 11, lb - 78)], 2.4, jit=.2, taper=False)
lay(arr(m), INK, 1)
lay(poly([(lx - 18, lb - 110), (lx, lb - 128), (lx + 18, lb - 110)]), INK, 1)

# ---------- the padlock: brass body, iron shackle, keyhole, in a dashed halo
PX, PY = 256, 300                       # centre of the lock body
glow(PX, PY, 170, '#f4c27a', .38); glow(PX, PY, 70, '#ffe6b0', .35)
m = L(); d = ImageDraw.Draw(m)          # shackle: a thick inked arch
aa = np.linspace(math.pi, 2 * math.pi, 50)
stroke(d, [(PX - 32, PY - 22)] + list(zip(PX + 32 * np.cos(aa), PY - 46 + 40 * np.sin(aa))) + [(PX + 32, PY - 22)], 12, 12, jit=.6, taper=False)
lay(arr(m), '#2a2c36', 1)
m = L(); d = ImageDraw.Draw(m)
stroke(d, [(PX - 36, PY - 46)] + list(zip(PX + 36 * np.cos(aa), PY - 46 + 44 * np.sin(aa)))[1:], 1.6, jit=.3)
lay(arr(m), '#b9b3a8', .7)              # highlight on the shackle
body = poly([(PX - 50, PY - 26), (PX + 50, PY - 26), (PX + 52, PY + 46), (PX + 40, PY + 58), (PX - 40, PY + 58), (PX - 52, PY + 46)])
gx = np.clip((xx - (PX - 50)) / 100, 0, 1)[..., None]
brass = hexc('#f6d48a') * (1 - gx) * .9 + hexc('#a8682b') * gx + hexc('#f6d48a') * .1 * (1 - gx)
canvas[:] = canvas * (1 - body[..., None]) + brass * body[..., None]
m = L(); d = ImageDraw.Draw(m)
outline = [(PX - 50, PY - 26), (PX + 50, PY - 26), (PX + 52, PY + 46), (PX + 40, PY + 58), (PX - 40, PY + 58), (PX - 52, PY + 46), (PX - 50, PY - 26)]
stroke(d, outline, 3.2, jit=.5, taper=False)
for o in np.arange(PX + 14, PX + 50, 5): stroke(d, [(o, PY - 20), (o + 4, PY + 52)], .9, jit=.3)   # hatch the shadow side
stroke(d, [(PX - 44, PY - 14), (PX + 44, PY - 14)], 1.2, jit=.3, taper=False)
lay(arr(m), '#3a2414', .9)
m = L(); d = ImageDraw.Draw(m)          # keyhole
dot(d, PX, PY + 8, 9)
d.polygon([P(PX - 6, PY + 12), P(PX + 6, PY + 12), P(PX + 9, PY + 38), P(PX - 9, PY + 38)], fill=255)
lay(arr(m), '#1a1210', 1)
m = L(); d = ImageDraw.Draw(m)
stroke(d, [(PX - 42, PY - 18), (PX - 44, PY + 40)], 2.2, jit=.3); lay(arr(m), '#fff2c8', .55)

hcx, hcy = PX, PY - 8
m = L(); d = ImageDraw.Draw(m)
for rr_, w, gap in [(96, 2.6, .1), (118, 1.4, .5)]:
    a = rng.uniform(0, 6.28); a0 = a
    while a < a0 + 6.28:
        da = rng.uniform(.5, 1.3)
        if rng.uniform() > gap:
            aa = np.linspace(a, a + da, 20); rj = rr_ + rng.uniform(-2, 2)
            stroke(d, list(zip(hcx + rj * np.cos(aa), hcy + rj * np.sin(aa))), w, jit=.7)
        a += da + rng.uniform(.08, .25)
lay(arr(m) * (Y < WATER).astype(np.float32), '#e9c58c', .75)

# ---------- water: ink ripples and long warm reflections
water = (Y > WATER + 2 + 2 * np.sin(xx / 13)).astype(np.float32)
wcol = hexc('#1d2a3d') * (1 - np.clip((yy - WATER) / 128, 0, 1))[..., None] + hexc('#121a27') * np.clip((yy - WATER) / 128, 0, 1)[..., None]
canvas[:] = canvas * (1 - water[..., None]) + wcol * water[..., None]
m = L(); d = ImageDraw.Draw(m)
for yv in np.arange(WATER + 10, 520, 9):
    x = rng.uniform(-20, 20)
    while x < 520:
        ln = rng.uniform(16, 60)
        stroke(d, [(x, yv), (x + ln / 2, yv + rng.uniform(-1.5, 1.5)), (x + ln, yv)], rng.uniform(1.0, 1.8))
        x += ln + rng.uniform(10, 30)
lay(arr(m) * water, '#3d4f68', .55)
for cx_, col, wdt, a_ in [(PX, '#f4c27a', 46, .75), (lx, '#ffcf8a', 14, .6), (mcx - 6, '#f3d6bb', 12, .45)]:
    m = L(); d = ImageDraw.Draw(m)
    for yv in np.arange(WATER + 8, 506, 7):
        k = 1 - (yv - WATER) / 140
        w_ = wdt * (0.5 + rng.uniform(0, .6)) * max(k, .25)
        xo = cx_ + rng.uniform(-4, 4)
        stroke(d, [(xo - w_, yv), (xo, yv + rng.uniform(-1, 1)), (xo + w_, yv)], rng.uniform(1.2, 2.4))
    lay(arr(m) * water, col, a_)

# ---------- tile mask, print texture, paper grain
Rr = 112
qx = np.clip(np.abs(xx - 256) - (256 - Rr), 0, None); qy = np.clip(np.abs(yy - 256) - (256 - Rr), 0, None)
alpha = ((qx ** 2 + qy ** 2) <= Rr * Rr).astype(np.float32)
big = Image.fromarray(np.dstack([canvas.clip(0, 255), alpha * 255]).astype(np.uint8), 'RGBA')
icon = big.resize((512, 512), Image.LANCZOS)
a = np.asarray(icon, np.float32)
g = rng.standard_normal((512, 512)).astype(np.float32)
gi = np.asarray(Image.fromarray(np.clip(128 + g * 40, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(.6)), np.float32) / 255
blot = (smooth(12, 1, seed=9)[::S, ::S] * .5 + .5)
a[..., :3] *= (1 + (gi[..., None] - .5) * .28) * (0.97 + 0.06 * blot[..., None])
icon = Image.fromarray(a.clip(0, 255).astype(np.uint8), 'RGBA')
icon.save(D + 'icon.png', optimize=True)

# ---------- README lockups (light and dark) and the 1280x640 social preview
from PIL import ImageFont
def font(names, size):
    for n in names:
        try: return ImageFont.truetype(n, size)
        except OSError: pass
    return ImageFont.load_default()
BOLD = ['/usr/share/fonts/opentype/inter/InterDisplay-Bold.otf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', 'DejaVuSans-Bold.ttf']
MED = ['/usr/share/fonts/opentype/inter/Inter-Medium.otf', '/System/Library/Fonts/Supplemental/Arial.ttf', 'DejaVuSans.ttf']
ic = lambda s: icon.resize((s, s), Image.LANCZOS)
def nujtech(name, h):
    nl = Image.open(D + name).convert('RGBA')
    return nl.resize((int(nl.width * h / nl.height), h), Image.LANCZOS)
for name, fg, mute in [('lockkeeper-logo.png', (28, 38, 56, 255), (88, 98, 118, 255)),
                       ('lockkeeper-logo-dark.png', (236, 227, 210, 255), (180, 186, 200, 255))]:
    im = Image.new('RGBA', (1200, 380), (0, 0, 0, 0))
    im.alpha_composite(ic(280), (48, 50))
    dr = ImageDraw.Draw(im)
    dr.text((370, 92), 'Lockkeeper', font=font(BOLD, 120), fill=fg)
    dr.text((374, 236), 'One MCP list. Keys in your keychain.', font=font(MED, 40), fill=mute)
    small = font(MED, 26)
    dr.text((376, 302), 'Powered by', font=small, fill=mute)
    im.alpha_composite(nujtech('nujtech-logo-white-400w.png' if 'dark' in name else 'nujtech-logo-color-400w.png', 38), (int(376 + dr.textlength('Powered by', font=small) + 12), 298))
    im.save(D + name, optimize=True)
grad = np.linspace(0, 1, 640)[:, None, None]
sp_arr = (hexc('#18212f') * (1 - grad) + hexc('#2f3b52') * grad) * np.ones((640, 1280, 1))
sp = Image.fromarray(np.dstack([sp_arr, np.full((640, 1280), 255)]).astype(np.uint8), 'RGBA')
sp.alpha_composite(ic(360), (100, 140))
dr = ImageDraw.Draw(sp)
dr.text((520, 196), 'Lockkeeper', font=font(BOLD, 112), fill=(236, 227, 210, 255))
sub2 = font(MED, 34)
dr.text((524, 336), 'Keys in your OS keychain, not in config files', font=font(MED, 31), fill=(232, 200, 150, 255))
dr.text((524, 388), 'Claude Code · Claude Desktop · Cursor · VS Code · Codex', font=font(MED, 24), fill=(180, 186, 200, 255))
small = font(MED, 28)
dr.text((524, 482), 'Free, powered by', font=small, fill=(240, 190, 120, 255))
sp.alpha_composite(nujtech('nujtech-logo-white-400w.png', 44), (int(524 + dr.textlength('Free, powered by', font=small) + 14), 478))
sp.convert('RGB').save(D + 'social-preview.png', optimize=True)
print('ok')
