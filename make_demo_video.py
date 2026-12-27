#!/usr/bin/env python3
"""Build Quaymark demo video: Pillow slides + real screenshots + edge-tts
synthetic narration + ffmpeg. Output: quaymark-demo.mp4 (1280x720,
H.264/AAC, under 3 minutes), quaymark-demo.srt, transcript.
Requires: ffmpeg, Pillow, edge-tts (pip install edge-tts).
Captions burned in + SRT sidecar. Demo data is real Stellar testnet
transactions (see demo.json); the stand-in demo issuer is disclosed
in the narration, on screen, and in the transcript."""
import asyncio, json, os, subprocess, textwrap
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
WORK = HERE / ".video-build"
WORK.mkdir(exist_ok=True)
W, H = 1280, 720
PAPER, CARD, INK, MUTED = (247, 242, 231), (255, 253, 247), (20, 33, 61), (92, 100, 112)
TEAL, CORAL, LINE = (14, 124, 123), (228, 87, 46), (227, 217, 198)
GREEN, RED, AMBER = (20, 99, 47), (160, 51, 20), (183, 121, 31)

# (title, subtitle, lines, screenshot or None, narration, burned caption)
SCENES = [
 ("Quaymark", "Invoice links that prove themselves paid",
  ["USDC invoicing on Stellar", "No screenshots. No “trust me, I sent it.”"],
  None,
  "Quaymark. Invoice links that prove themselves paid, in USDC on Stellar. "
  "No screenshots, and no trust me, I sent it.",
  "Invoice links that prove themselves paid."),
 ("The problem", "Anyone can issue a token called USDC",
  ["The code is just a label", "Only the issuer makes it the real thing",
   "A screenshot proves nothing"],
  None,
  "Here is the problem. Anyone can issue a token called USDC. The code is "
  "just a label. Only the issuer account makes it the real thing, and a "
  "screenshot from the payer proves nothing.",
  "Anyone can issue “USDC”. Only the issuer is real."),
 ("One link is the invoice", "Amount, issuer, recipient, memo",
  ["No account, no database, no custody",
   "Payer gets copyable fields and a wallet link"],
  "01-home.png",
  "A freelancer sends one link. It states the amount, the exact USDC "
  "issuer, the recipient address, and a memo reference. No account, no "
  "database, and Quaymark never holds funds or keys.",
  "One link: amount, issuer, recipient, memo."),
 ("Paid in full", "QM-DEMO-001 — checked live on Horizon",
  ["25 of 25 USDC received", "Still owed: 0", "Transaction link on the proof page"],
  "02-proof-paid.png",
  "When the payer pays, the link checks Horizon itself and stamps itself "
  "paid. This is a real testnet payment: twenty-five of twenty-five "
  "received, nothing still owed, with the transaction linked.",
  "Paid: 25 of 25, checked live on Horizon."),
 ("Wrong issuer, caught", "QM-DEMO-004 — look-alike USDC",
  ["25 look-alike USDC arrived", "Counted: 0. Still owed: 25",
   "The impostor issuer is named"],
  "03-proof-wrong-issuer.png",
  "Now the catch. Twenty-five look-alike USDC arrived with the right memo, "
  "but from the wrong issuer. It counts for zero, the bill is still owed, "
  "and the proof page names the impostor issuer.",
  "Look-alike USDC caught. Counted: zero."),
 ("Honest states", "Part-paid, overpaid, unpaid",
  ["QM-DEMO-002: 10 of 25, part-paid", "QM-DEMO-003: 30 of 25, overpaid",
   "QM-DEMO-005: unpaid, by design"],
  "04-proof-part-paid.png",
  "Part-payments add up and say so. Overpayments say so. Unpaid says so. "
  "Five real testnet invoices show every state an invoice can be in, and "
  "every hash opens on an explorer.",
  "Part-paid, overpaid, unpaid — all honest."),
 ("Exact, and careful", "66 tests, stroop-level accounting",
  ["One stroop short is part-paid", "Address checksums validated",
   "Memo-ID and failed payments never count"],
  None,
  "The money math is exact, in integer stroops, so one stroop short reads "
  "part-paid. Addresses are checksum-validated, crafted links are rejected, "
  "and sixty-six tests, including tamper rejection and selective disclosure, cover the edges, with Ed25519 signing, proof receipts, and a recipient readiness check that confirms the account can actually receive the asset before anyone pays.",
  "Exact stroops. Checksums. 66 tests."),
 ("Honest limits", "What this build does not claim",
  ["Demo uses a labelled stand-in testnet issuer",
   "Unsigned links: trust the sender; Ed25519 signing optional",
   "Mainnet mode live; no mainnet invoice paid through it yet"],
  None,
  "Honest limits. The demo settles in stand-in testnet USDC, labelled "
  "everywhere, because canonical testnet USDC only comes from Circle's "
  "faucet. Unsigned links are only as trustworthy as whoever sent them; "
  "creators can sign with their Stellar key instead. Mainnet mode is live, "
  "verified read-only against a real USDC payment.",
  "Stand-in demo issuer, labelled. Signing optional."),
 ("Quaymark", "quaymark.eyechainlabs.cv",
  ["github.com/festac-dev/quaymark",
   "It watches and proves. It never holds your money."],
  None,
  "Quaymark. Send one link, and it proves itself paid. Try the live demo, "
  "and read the code on GitHub, festac-dev, quaymark.",
  "Send one link. It proves itself paid."),
]

def font(size, bold=False, serif=False):
    if serif:
        paths = ["/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf" if bold
                 else "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf"]
    else:
        paths = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold
                 else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]
    for p in paths:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()

def slide(i, title, sub, lines, shot_name, caption):
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)
    for j, col in enumerate([TEAL, CORAL, INK] * 14):
        d.rectangle([j * 32, 0, j * 32 + 32, 8], fill=col)
    d.text((64, 48), title, font=font(52, True, serif=True), fill=INK)
    d.text((64, 118), sub, font=font(29, True), fill=TEAL)
    text_w = 560 if shot_name else 1150
    y = 200
    for ln in lines:
        col = RED if any(k in ln for k in ("look-alike", "unsigned", "stand-in")) else INK
        d.ellipse([64, y + 12, 74, y + 22], fill=CORAL)
        for part in textwrap.wrap(ln, 34 if shot_name else 66):
            d.text((92, y), part, font=font(30), fill=col)
            y += 42
        y += 18
    if shot_name:
        p = HERE / "screenshots" / shot_name
        if p.exists():
            im = Image.open(p).convert("RGB")
            box = (700, 170, 1216, 600)
            scale = max((box[2] - box[0]) / im.width, (box[3] - box[1]) / im.height)
            im = im.resize((int(im.width * scale), int(im.height * scale)))
            im = im.crop((0, 0, box[2] - box[0], box[3] - box[1]))
            img.paste(im, (box[0], box[1]))
            d.rounded_rectangle(box, 14, outline=LINE, width=3)
    d.rectangle([0, H - 96, W, H], fill=INK)
    cap = textwrap.wrap(caption, 74)
    y = H - 82 if len(cap) > 1 else H - 64
    for part in cap:
        tw = d.textlength(part, font=font(27, True))
        d.text(((W - tw) / 2, y), part, font=font(27, True), fill=(255, 255, 255))
        y += 36
    d.text((W - 110, 44), f"{i + 1}/{len(SCENES)}", font=font(21), fill=MUTED)
    p = WORK / f"slide{i}.png"
    img.save(p)
    return p

async def tts(text, out):
    import edge_tts
    await edge_tts.Communicate(text, "en-US-ChristopherNeural", rate="-4%").save(str(out))

def dur(p):
    r = subprocess.run(["ffprobe", "-v", "quiet", "-print_format", "json",
                        "-show_format", str(p)], capture_output=True, text=True, check=True)
    return float(json.loads(r.stdout)["format"]["duration"])

def srt_time(s):
    h, m = int(s // 3600), int(s % 3600 // 60)
    return f"{h:02d}:{m:02d}:{s % 60:06.3f}".replace(".", ",")

def main():
    segs, srt, t = [], [], 0.0
    for i, (title, sub, lines, shot_name, narration, caption) in enumerate(SCENES):
        png = slide(i, title, sub, lines, shot_name, caption)
        mp3 = WORK / f"voice{i}.mp3"
        asyncio.run(tts(narration, mp3))
        d = dur(mp3) + 0.7
        seg = WORK / f"seg{i}.mp4"
        subprocess.run(["ffmpeg", "-y", "-loop", "1", "-i", str(png), "-i", str(mp3),
                        "-vf", "fps=30,format=yuv420p", "-c:v", "libx264",
                        "-preset", "medium", "-crf", "20", "-c:a", "aac",
                        "-b:a", "160k", "-af", "apad", "-t", f"{d:.3f}",
                        "-shortest", str(seg)], check=True, capture_output=True)
        segs.append(seg)
        srt.append(f"{i + 1}\n{srt_time(t)} --> {srt_time(t + d)}\n{narration}\n")
        t += d
        print(f"scene {i + 1}: {d:.1f}s")
    lst = WORK / "list.txt"
    lst.write_text("".join(f"file '{s}'\n" for s in segs))
    out = HERE / "quaymark-demo.mp4"
    subprocess.run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(lst),
                    "-c", "copy", "-movflags", "+faststart", str(out)],
                   check=True, capture_output=True)
    (HERE / "quaymark-demo.srt").write_text("\n".join(srt))
    (HERE / "quaymark-demo-transcript.txt").write_text(
        "Quaymark demo transcript (synthetic narration; real Stellar testnet "
        "demo transactions; stand-in demo issuer disclosed)\n\n"
        + "\n\n".join(s[4] for s in SCENES) + "\n")
    assert t <= 180, f"video too long: {t:.1f}s"
    print(f"TOTAL {t:.1f}s -> {out} ({out.stat().st_size / 1e6:.2f} MB)")

if __name__ == "__main__":
    main()
