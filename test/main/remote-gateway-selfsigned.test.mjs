import assert from 'node:assert/strict'
import { createHash, createPublicKey, generateKeyPairSync, X509Certificate } from 'node:crypto'
import test from 'node:test'

import selfsigned from 'selfsigned'

function createP256KeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  }
}

function spkiFingerprint(spki) {
  const key = typeof spki === 'string' ? createPublicKey(spki) : spki.type === 'public' ? spki : createPublicKey(spki)
  const der = key.export({ type: 'spki', format: 'der' })
  return createHash('sha256').update(der).digest('base64url')
}

async function issueCert(keyPair, { ips, notBefore, notAfter }) {
  return selfsigned.generate([{ name: 'commonName', value: 'Workbench test-host' }], {
    keyPair,
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: notBefore,
    notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [{ type: 2, value: 'localhost' }, ...ips.map((ip) => ({ type: 7, ip }))],
      },
    ],
  })
}

test('selfsigned issues a P-256 cert with multiple IPv4 SANs from an existing key pair', async () => {
  const keyPair = createP256KeyPair()
  const ips = ['192.168.1.100', '10.0.0.7']
  const result = await issueCert(keyPair, {
    ips,
    notBefore: new Date('2026-01-01T00:00:00Z'),
    notAfter: new Date('2027-01-01T00:00:00Z'),
  })

  const cert = new X509Certificate(result.cert)
  const san = cert.subjectAltName ?? ''
  for (const ip of ips) {
    assert.ok(san.includes(`IP Address:${ip}`), `SAN missing ${ip}: ${san}`)
  }
  assert.ok(san.includes('DNS:localhost'), `SAN missing localhost: ${san}`)

  assert.equal(cert.publicKey.asymmetricKeyType, 'ec')
  assert.equal(cert.publicKey.asymmetricKeyDetails.namedCurve, 'prime256v1')
  assert.equal(cert.issuer, cert.subject, 'self-signed certificate should have issuer === subject')
  assert.ok(cert.verify(cert.publicKey, 'sha256'), 'self-signature should verify with its own key')

  assert.equal(spkiFingerprint(cert.publicKey), spkiFingerprint(keyPair.publicKey))
})

test('renewal with the same key pair keeps the SPKI fingerprint stable', async () => {
  const keyPair = createP256KeyPair()
  const fingerprint = spkiFingerprint(keyPair.publicKey)

  const first = await issueCert(keyPair, {
    ips: ['192.168.1.100'],
    notBefore: new Date('2026-01-01T00:00:00Z'),
    notAfter: new Date('2027-01-01T00:00:00Z'),
  })
  const renewed = await issueCert(keyPair, {
    ips: ['192.168.1.100', '192.168.1.101'],
    notBefore: new Date('2027-01-01T00:00:00Z'),
    notAfter: new Date('2028-01-01T00:00:00Z'),
  })

  const firstCert = new X509Certificate(first.cert)
  const renewedCert = new X509Certificate(renewed.cert)

  assert.notEqual(first.cert, renewed.cert, 'renewal must re-issue the certificate body')
  assert.equal(renewedCert.validFromDate.toISOString(), '2027-01-01T00:00:00.000Z')
  assert.ok((renewedCert.subjectAltName ?? '').includes('IP Address:192.168.1.101'))
  assert.equal(spkiFingerprint(firstCert.publicKey), fingerprint)
  assert.equal(spkiFingerprint(renewedCert.publicKey), fingerprint)
})
