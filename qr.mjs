// Local QR generation for the SEP-7 payment link. No CDN, no network,
// no third-party QR API seeing the invoice: the encoder is vendored
// (qr-vendor.mjs, qrcode-generator 1.4.4, MIT) and runs in the page.
//
// The payload is the SEP-7 `web+stellar:pay?...` URI, which is plain
// ASCII by construction (URLSearchParams percent-encodes), so byte mode
// is exact. Error-correction level M, version auto-sized.
import qrcode from "./qr-vendor.mjs";

export function qrModules(text) {
  const payload = String(text ?? "");
  if (!payload) throw new Error("Nothing to encode as a QR code.");
  if (!/^[\x20-\x7e]+$/.test(payload)) {
    throw new Error("QR payload must be printable ASCII (SEP-7 links are).");
  }
  const qr = qrcode(0, "M"); // typeNumber 0 = auto-size
  qr.addData(payload, "Byte");
  try {
    qr.make();
  } catch {
    throw new Error("This payment link is too long for a QR code.");
  }
  const count = qr.getModuleCount();
  const rows = [];
  for (let r = 0; r < count; r++) {
    let row = "";
    for (let c = 0; c < count; c++) row += qr.isDark(r, c) ? "1" : "0";
    rows.push(row);
  }
  return rows;
}

// Inline SVG string with a 4-module quiet zone. Dark runs are merged
// horizontally so the markup stays small. Callers insert it as an
// <img src="data:image/svg+xml,..."> or via DOMParser — never innerHTML
// with unescaped data (the path data here is generated, not user text).
export function qrSvg(text, { size = 220 } = {}) {
  const rows = qrModules(text);
  const n = rows.length;
  const quiet = 4;
  const dim = n + quiet * 2;
  let path = "";
  rows.forEach((row, r) => {
    let c = 0;
    while (c < n) {
      if (row[c] !== "1") { c++; continue; }
      let run = 1;
      while (c + run < n && row[c + run] === "1") run++;
      path += `M${c + quiet} ${r + quiet}h${run}v1h-${run}z`;
      c += run;
    }
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" ` +
    `viewBox="0 0 ${dim} ${dim}" role="img" aria-label="QR code for the payment link">` +
    `<rect width="${dim}" height="${dim}" fill="#ffffff"/>` +
    `<path d="${path}" fill="#14213d"/></svg>`
  );
}

export function qrDataUri(text, opts) {
  return `data:image/svg+xml;utf8,${encodeURIComponent(qrSvg(text, opts))}`;
}
