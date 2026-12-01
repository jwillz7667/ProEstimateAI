import { X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { APPLE_ROOT_CA_G3 } from "./apple-root-cert";
import { certificateExtensionOids } from "./x509-extensions";

// Test-only certificates (throwaway keys) carrying the same marker
// extensions as Apple's receipt-signing leaf and WWDR intermediate.
const LEAF_PEM = `-----BEGIN CERTIFICATE-----
MIIBhzCCAS2gAwIBAgIUIdTR+NMiicv9PpIfenwgA7DMlJ0wCgYIKoZIzj0EAwIw
EzERMA8GA1UEAwwIVGVzdFdXRFIwHhcNMjYxMjAxMTYwMDU3WhcNMjYxMjMxMTYw
MDU3WjATMREwDwYDVQQDDAhUZXN0TGVhZjBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABPZXzsq5SWohrsEETQL/z23+R5sJcEjfJucufWTWo+V/RJovPKFD1Mah4Uga
TTmKJklhpEtXRB+s3CwP00dXBaujXzBdMAkGA1UdEwQCMAAwEAYKKoZIhvdjZAYL
AQQCBQAwHQYDVR0OBBYEFEESYENpPYF/6+rGfWRectyQgj9FMB8GA1UdIwQYMBaA
FMQUjMAzXf7N6Jk8CDZhzgvDoFFnMAoGCCqGSM49BAMCA0gAMEUCICikekhS8RLE
fAY78Rx3Tj9OOu8opE2hT1VpRjguPT0jAiEA/hArelOylIyESsx3DP8KJPFdCw3Z
mvTPINsrvbbcpLU=
-----END CERTIFICATE-----`;
const INTERMEDIATE_PEM = `-----BEGIN CERTIFICATE-----
MIIBjjCCATOgAwIBAgIUUFm5dqOFIT3kcWjg0ZKFqDCimu0wCgYIKoZIzj0EAwIw
EzERMA8GA1UEAwwIVGVzdFJvb3QwHhcNMjYxMjAxMTYwMDU3WhcNMjYxMjMxMTYw
MDU3WjATMREwDwYDVQQDDAhUZXN0V1dEUjBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABEGmPy9Tbk9Hxi/udP2fyWkKfw8ipt20ypAGkpKS0S44m0aPv1zhurRtd1ng
fNN9TDmk6XbIAEO23py2EpN/JBGjZTBjMA8GA1UdEwEB/wQFMAMBAf8wEAYKKoZI
hvdjZAYCAQQCBQAwHQYDVR0OBBYEFMQUjMAzXf7N6Jk8CDZhzgvDoFFnMB8GA1Ud
IwQYMBaAFHAxr83vN0Ca0ic0m2C0aWmURJOaMAoGCCqGSM49BAMCA0kAMEYCIQCI
KCwJizsHXG7YFD/H6RP6lVxJ/PAbcWE7VFSSjLrH3gIhAL+Fq8L1rnfHyC1UnPFv
ZS/5qjpZ24qZq7U6hdYHn/wJ
-----END CERTIFICATE-----`;

describe("certificateExtensionOids", () => {
  it("finds Apple's receipt-signing marker on a leaf", () => {
    const oids = certificateExtensionOids(new X509Certificate(LEAF_PEM).raw);
    expect(oids).toContain("1.2.840.113635.100.6.11.1");
    expect(oids).toContain("2.5.29.19");
  });

  it("finds Apple's WWDR marker on an intermediate", () => {
    const oids = certificateExtensionOids(new X509Certificate(INTERMEDIATE_PEM).raw);
    expect(oids).toContain("1.2.840.113635.100.6.2.1");
    expect(oids).not.toContain("1.2.840.113635.100.6.11.1");
  });

  it("parses the real Apple Root CA G3, which carries neither marker", () => {
    const oids = certificateExtensionOids(APPLE_ROOT_CA_G3.raw);
    expect(oids).toEqual(expect.arrayContaining(["2.5.29.14", "2.5.29.19", "2.5.29.15"]));
    expect(oids).not.toContain("1.2.840.113635.100.6.11.1");
    expect(oids).not.toContain("1.2.840.113635.100.6.2.1");
  });

  it("rejects truncated input", () => {
    const raw = new X509Certificate(LEAF_PEM).raw;
    expect(() => certificateExtensionOids(raw.subarray(0, raw.length - 10))).toThrow();
  });
});
