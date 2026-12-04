import { mkdirSync, existsSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

mkdirSync('.local/tls', { recursive: true, mode: 0o700 });
chmodSync('.local', 0o700);
chmodSync('.local/tls', 0o700);
if (!existsSync('.local/tls/key.pem') || !existsSync('.local/tls/cert.pem')) {
  const result = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      '.local/tls/key.pem',
      '-out',
      '.local/tls/cert.pem',
      '-days',
      '30',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  if (result.status !== 0)
    throw new Error('OpenSSL with -addext support is required for local TLS');
}
chmodSync('.local/tls/key.pem', 0o600);
chmodSync('.local/tls/cert.pem', 0o600);
console.log('Local TLS ready. Self-signed; no system trust store changed.');
