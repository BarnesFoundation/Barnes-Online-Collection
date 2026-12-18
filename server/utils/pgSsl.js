// TLS settings for the V2 store connection: encrypted, and the server's certificate must check out.
// The site connects through RDS Proxy (certificate from AWS Certificate Manager, signed by the Amazon roots
// already in Node's trust store) or straight to RDS (signed by an RDS CA). Trust both: Node's default roots
// plus the RDS bundle from https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem (public
// certificates, not secrets). Setting `ca` replaces the defaults, hence the explicit tls.rootCertificates.
const fs = require("fs");
const path = require("path");
const tls = require("tls");

const RDS_CA_PATH = path.join(__dirname, "rds-global-bundle.pem");

function pgSsl(rdsBundle = fs.readFileSync(RDS_CA_PATH, "utf8")) {
  return { ca: [...tls.rootCertificates, rdsBundle], rejectUnauthorized: true };
}

module.exports = { pgSsl, RDS_CA_PATH };
