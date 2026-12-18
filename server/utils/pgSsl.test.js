const tls = require("tls");
const { X509Certificate } = require("crypto");
const { pgSsl } = require("./pgSsl");

describe("pgSsl", () => {
  const ssl = pgSsl();

  it("verifies the server certificate", () => {
    expect(ssl.rejectUnauthorized).toBe(true);
  });

  it("trusts Node's default roots (RDS Proxy's Amazon certificates) and the RDS CAs", () => {
    expect(ssl.ca).toEqual(expect.arrayContaining(tls.rootCertificates));
    const bundle = ssl.ca[ssl.ca.length - 1];
    const certs =
      bundle.match(
        /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g
      ) || [];
    const subjects = certs.map((c) => new X509Certificate(c).subject);
    expect(subjects.some((s) => s.includes("us-east-1"))).toBe(true);
    expect(
      tls.rootCertificates.some((c) =>
        new X509Certificate(c).subject.includes("Amazon Root CA 1")
      )
    ).toBe(true);
  });
});
