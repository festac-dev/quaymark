#!/usr/bin/env python3
"""Build quaymark-deck.pdf (10 slides, 1280x720) with Pillow.
Brand-matched to the app: paper, ink, teal, coral. Screenshots embedded
are the real renders in screenshots/. Requires Pillow only."""
import os, textwrap
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
W, H = 1280, 720
PAPER, CARD, INK, MUTED = (247, 242, 231), (255, 253, 247), (20, 33, 61), (92, 100, 112)
TEAL, CORAL, AMBER, LINE = (14, 124, 123), (228, 87, 46), (183, 121, 31), (227, 217, 198)
GREEN, RED = (20, 99, 47), (160, 51, 20)

def font(size, bold=False, serif=False):
    if serif:
        paths = ["/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf" if bold
                 else "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf"]
    else:
        paths = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold
                 else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                 "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf" if bold
                 else "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"]
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()

def base(kicker, title):
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)
    for i, col in enumerate([TEAL, CORAL, INK] * 14):
        d.rectangle([i * 32, 0, i * 32 + 32, 8], fill=col)
    d.rounded_rectangle([64, 44, 104, 84], 9, fill=INK)
    d.text((76, 50), "Q", font=font(26, True, serif=True), fill=PAPER)
    d.text((116, 52), "Quaymark", font=font(24, True, serif=True), fill=INK)
    d.text((64, 118), kicker.upper(), font=font(17, True), fill=CORAL)
    y = 148
    for part in textwrap.wrap(title, 42):
        d.text((64, y), part, font=font(46, True, serif=True), fill=INK)
        y += 56
    return img, d, y + 14

def bullets(d, lines, x=64, y=300, width=62, size=27, gap=16):
    for ln in lines:
        col = INK
        if ln.startswith("! "):
            col, ln = RED, ln[2:]
        elif ln.startswith("+ "):
            col, ln = GREEN, ln[2:]
        d.ellipse([x, y + 11, x + 10, y + 21], fill=TEAL)
        for part in textwrap.wrap(ln, width):
            d.text((x + 28, y), part, font=font(size), fill=col)
            y += size + 9
        y += gap
    return y

def shot(img, name, box):
    p = HERE / "screenshots" / name
    if not p.exists():
        return
    im = Image.open(p).convert("RGB")
    x0, y0, x1, y1 = box
    scale = max((x1 - x0) / im.width, (y1 - y0) / im.height)
    im = im.resize((int(im.width * scale), int(im.height * scale)))
    im = im.crop((0, 0, x1 - x0, y1 - y0))
    img.paste(im, (x0, y0))
    ImageDraw.Draw(img).rounded_rectangle(box, 14, outline=LINE, width=3)

def footer(d, n):
    d.text((64, H - 44), "quaymark.eyechainlabs.cv  ·  github.com/festac-dev/quaymark",
           font=font(17), fill=MUTED)
    d.text((W - 110, H - 44), f"{n} / 10", font=font(17), fill=MUTED)

slides = []

# 1 Title
img = Image.new("RGB", (W, H), PAPER); d = ImageDraw.Draw(img)
for i, col in enumerate([TEAL, CORAL, INK] * 14):
    d.rectangle([i * 32, 0, i * 32 + 32, 8], fill=col)
d.rounded_rectangle([64, 70, 128, 134], 14, fill=INK)
d.text((82, 80), "Q", font=font(44, True, serif=True), fill=PAPER)
d.text((64, 190), "USDC INVOICING ON STELLAR", font=font(19, True), fill=CORAL)
d.text((64, 230), "Send one link.", font=font(76, True, serif=True), fill=INK)
d.text((64, 318), "It proves itself paid.", font=font(76, True, serif=True), fill=INK)
bullets(d, ["Invoice links that check Horizon themselves and stamp paid,",
            "part-paid, overpaid — or wrong issuer."], y=440, size=29)
d.text((64, 580), "Stellar Hacks: Full Orbit  ·  Festus Joseph  ·  testnet demo + mainnet mode, honestly labelled",
       font=font(20), fill=MUTED)
slides.append(img)

# 2 Problem
img, d, y = base("The problem", "“Trust me, I sent it” is not proof")
bullets(d, ["Freelancers invoice in stablecoins, then chase screenshots.",
            "An explorer link proves a payment happened — not that it",
            "settles this invoice, for this amount, to this address.",
            "! Worse: anyone can issue a token called USDC.",
            "The code is a label. Only the issuer makes it real."], y=y + 10)
footer(d, 2); slides.append(img)

# 3 Product / home screenshot
img, d, y = base("The product", "One link states the whole invoice")
bullets(d, ["Amount, exact issuer, recipient, memo — in the link.",
            "No account, no database, no custody. Ever.",
            "Payer gets copyable fields + a SEP-7 wallet link.",
            "+ The same link becomes the proof page."], y=y + 10, width=40)
shot(img, "01-home.png", (700, 150, 1216, 640))
footer(d, 3); slides.append(img)

# 4 How verification works
img, d, y = base("How the check works", "Horizon is the referee")
bullets(d, ["1. Proof page asks Horizon for payments to the recipient,",
            "    joined with transactions so the memo is visible.",
            "2. Only successful, text-memo payments to that address",
            "    with that reference are even considered.",
            "3. Code AND issuer must match exactly. Totals add up",
            "    across part-payments, in integer stroops.",
            "4. The stamp says paid, part-paid, overpaid, unpaid —",
            "    or wrong issuer, with transaction links."], y=y + 6, size=26)
footer(d, 4); slides.append(img)

# 5 Five demo states
img, d, y = base("Live testnet evidence", "Five invoices, every way it can go")
rows = [("QM-DEMO-001", "PAID IN FULL", "25 of 25", GREEN, "602f567f…9152fb"),
        ("QM-DEMO-002", "PART-PAID", "10 of 25", AMBER, "c40994da…0b32bc"),
        ("QM-DEMO-003", "OVERPAID", "30 of 25", TEAL, "bcad3dec…923c53"),
        ("QM-DEMO-004", "WRONG ISSUER", "look-alike caught", RED, "d1489d29…39c42b1"),
        ("QM-DEMO-005", "UNPAID", "no payment, by design", MUTED, "—")]
for inv, label, detail, col, h in rows:
    d.rounded_rectangle([64, y, 1216, y + 62], 12, fill=CARD, outline=LINE, width=2)
    d.text((92, y + 16), inv, font=font(25, True), fill=INK)
    d.text((360, y + 16), label, font=font(25, True), fill=col)
    d.text((700, y + 16), detail, font=font(25), fill=INK)
    d.text((1010, y + 19), h, font=font(20), fill=MUTED)
    y += 76
d.text((64, y + 6), "Real Stellar testnet transactions. Open any hash on an explorer.",
       font=font(21), fill=MUTED)
footer(d, 5); slides.append(img)

# 6 Wrong issuer screenshot
img, d, y = base("The catch", "Look-alike USDC never settles a bill")
bullets(d, ["25 “USDC” arrived with the right memo —",
            "from the wrong issuer.",
            "! Counted: 0. Still owed: 25.",
            "The proof page names the impostor issuer",
            "instead of quietly ignoring it."], y=y + 10, width=40)
shot(img, "03-proof-wrong-issuer.png", (700, 150, 1216, 640))
footer(d, 6); slides.append(img)

# 7 Paid screenshot
img, d, y = base("The proof", "Paid means paid — to the stroop")
bullets(d, ["Received, still owed, counted payments,",
            "explorer links, checked-at time.",
            "Either side can share the same link and",
            "see the same proof. No screenshots.",
            "+ One stroop short reads part-paid."], y=y + 10, width=40)
shot(img, "02-proof-paid.png", (700, 150, 1216, 640))
footer(d, 7); slides.append(img)

# 8 Engineering / security
img, d, y = base("Built carefully", "Exact money, hostile links assumed")
bullets(d, ["+ Integer-stroop accounting (BigInt). No float epsilon.",
            "+ StrKey checksum validation — typos rejected up front.",
            "+ Crafted links validated on decode: amount, asset,",
            "    addresses, memo length. Bad link, plain error page.",
            "+ Memo-ID/hash memos never count. Failed txs never count.",
            "+ Path payments counted by what was delivered.",
            "+ Network inside the signed payload: mainnet invoices",
            "    check Horizon mainnet only; cross-network issuers refused.",
            "+ 66 tests: stroops, checksums, pagination, Ed25519 +",
            "    HMAC signing, receipts, QR, mainnet, readiness."], y=y + 4, size=25)
footer(d, 8); slides.append(img)

# 9 Honest limits
img, d, y = base("Honest limits", "What Quaymark does not claim")
bullets(d, ["! Demo settles in stand-in testnet USDC we control —",
            "    canonical testnet USDC only comes from Circle's",
            "    browser faucet. Labelled on every proof page.",
            "! Unsigned links are editable; optional Ed25519 signing",
            "    with the creator Stellar key (or HMAC) detects edits.",
            "Text memos only; 1,000-payment read bound, truncation",
            "    surfaced. Classic + path payments, no Soroban yet.",
            "Mainnet verified read-only vs a real USDC payment;",
            "    no invoice paid through Quaymark on mainnet yet.",
            "Live site redeployed 2026-12-27 (v0.6.0)."], y=y + 4, size=25)
footer(d, 9); slides.append(img)

# 10 Close
img, d, y = base("Try it", "Open a demo invoice. Watch it check.")
bullets(d, ["Live: quaymark.eyechainlabs.cv",
            "Mirror: quaymark.vercel.app",
            "Code: github.com/festac-dev/quaymark",
            "Run it: npm install && npm start   ·   npm test (66 tests)",
            "+ No custody, no account, no “trust me.”"], y=y + 16, size=28)
d.text((64, 600), "Quaymark watches and proves. It never holds your money or your keys.",
       font=font(23, True, serif=True), fill=TEAL)
footer(d, 10); slides.append(img)

out = HERE / "quaymark-deck.pdf"
slides[0].save(out, "PDF", resolution=96.0, save_all=True, append_images=slides[1:])
print(f"{len(slides)} slides -> {out} ({out.stat().st_size/1024:.0f} KB)")
