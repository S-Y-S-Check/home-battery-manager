import { generateKeyPairSync, sign } from 'node:crypto';

/**
 * A certificate for one IPv4 address that signs itself, made on the spot (so
 * no key is kept in the repo): the least X.509 that TLS accepts.
 */
export function selfSigned(ip = '127.0.0.1'): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const der = (tag: number, ...parts: Uint8Array[]): Buffer => {
    const body = Buffer.concat(parts);
    const n = body.length;
    const length =
      n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
  };
  const seq = (...parts: Uint8Array[]) => der(0x30, ...parts);
  const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
  const time = (ms: number) =>
    der(
      0x17,
      Buffer.from(
        `${new Date(ms).toISOString().replace(/\D/g, '').slice(2, 14)}Z`
      )
    );
  const DAY = 86_400_000;
  const algorithm = seq(oid('2a8648ce3d040302')); // ecdsa-with-SHA256
  const name = seq(
    der(0x31, seq(oid('550403'), der(0x0c, Buffer.from('localhost'))))
  );
  const extensions = seq(
    // basicConstraints: a certificate authority, its own.
    seq(oid('551d13'), der(0x04, seq(der(0x01, Buffer.from([0xff]))))),
    // subjectAltName
    seq(
      oid('551d11'),
      der(0x04, seq(der(0x87, Buffer.from(ip.split('.').map(Number)))))
    )
  );
  const body = seq(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    algorithm,
    name,
    seq(time(Date.now() - DAY), time(Date.now() + DAY)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, extensions)
  );
  const signature = sign('sha256', body, privateKey);
  const cert = seq(
    body,
    algorithm,
    der(0x03, Buffer.from([0]), signature)
  ).toString('base64');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n`,
  };
}
