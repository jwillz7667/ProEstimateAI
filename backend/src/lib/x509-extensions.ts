/**
 * Minimal DER reader that lists the extension OIDs of an X.509 certificate.
 *
 * Node's `X509Certificate` exposes no generic extension accessor, and Apple's
 * StoreKit verification needs to confirm two Apple-specific marker
 * extensions (see `apple-storekit.ts`). Only the structure needed to reach
 * `tbsCertificate.extensions` is parsed; anything malformed throws.
 */

interface Tlv {
  tag: number;
  /** Offset of the first content byte. */
  start: number;
  /** Offset one past the last content byte. */
  end: number;
}

function readTlv(buf: Buffer, offset: number, limit: number): Tlv {
  if (offset + 2 > limit) throw new Error("DER: truncated header");
  const tag = buf[offset];
  let len = buf[offset + 1];
  let pos = offset + 2;
  if (len & 0x80) {
    const count = len & 0x7f;
    if (count === 0 || count > 4 || pos + count > limit) {
      throw new Error("DER: unsupported length");
    }
    len = 0;
    for (let i = 0; i < count; i++) len = len * 256 + buf[pos + i];
    pos += count;
  }
  if (pos + len > limit) throw new Error("DER: length exceeds buffer");
  return { tag, start: pos, end: pos + len };
}

function children(buf: Buffer, parent: Tlv): Tlv[] {
  const out: Tlv[] = [];
  let pos = parent.start;
  while (pos < parent.end) {
    const child = readTlv(buf, pos, parent.end);
    out.push(child);
    pos = child.end;
  }
  return out;
}

/** Decode the content bytes of a DER OBJECT IDENTIFIER into dotted form. */
function decodeOid(bytes: Buffer): string {
  if (bytes.length === 0) throw new Error("DER: empty OID");
  const first = bytes[0];
  const arc = first < 80 ? Math.floor(first / 40) : 2;
  const parts: number[] = [arc, first - arc * 40];
  let value = 0;
  for (let i = 1; i < bytes.length; i++) {
    value = value * 128 + (bytes[i] & 0x7f);
    if (!(bytes[i] & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join(".");
}

const SEQUENCE = 0x30;
const OID = 0x06;
const EXTENSIONS_TAG = 0xa3; // [3] EXPLICIT in TBSCertificate

/** Dotted OIDs of every extension present in a DER-encoded certificate. */
export function certificateExtensionOids(der: Buffer): string[] {
  const cert = readTlv(der, 0, der.length);
  if (cert.tag !== SEQUENCE) throw new Error("DER: certificate is not a SEQUENCE");
  const tbs = children(der, cert)[0];
  if (!tbs || tbs.tag !== SEQUENCE) throw new Error("DER: missing tbsCertificate");
  const extWrapper = children(der, tbs).find((c) => c.tag === EXTENSIONS_TAG);
  if (!extWrapper) return [];
  const extSeq = children(der, extWrapper)[0];
  if (!extSeq || extSeq.tag !== SEQUENCE) throw new Error("DER: malformed extensions");
  return children(der, extSeq).map((ext) => {
    const id = children(der, ext)[0];
    if (ext.tag !== SEQUENCE || !id || id.tag !== OID) {
      throw new Error("DER: malformed extension");
    }
    return decodeOid(der.subarray(id.start, id.end));
  });
}
