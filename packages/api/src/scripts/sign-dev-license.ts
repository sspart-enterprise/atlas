// Sign a development licence with the private half of the key compiled into
// services/license-key.ts (kept outside the repo). Stand-in for the License
// Portal until it exists; never ship the private key.
//
//   pnpm -F @atlas/api exec tsx src/scripts/sign-dev-license.ts <private.pem> [seats] [days] [online|offline]

import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [keyPath, seats = '10', days = '365', mode = 'offline'] = process.argv.slice(2);
if (!keyPath) {
    console.error('usage: sign-dev-license.ts <private.pem> [seats] [days] [online|offline]');
    process.exit(1);
}
const now = Date.now();
const payload = {
    license_id: `dev-${randomUUID()}`,
    customer_name: 'Development',
    org_name: 'Development',
    tier: 'enterprise',
    seats: Number(seats),
    features: [],
    issued_at: new Date(now).toISOString(),
    expires_at: new Date(now + Number(days) * 86_400_000).toISOString(),
    mode,
};
const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
const sig = sign(null, Buffer.from(body), createPrivateKey(readFileSync(keyPath))).toString('base64url');
process.stdout.write(`${body}.${sig}\n`);
