// Test licences (spec §12 "license signature tamper → rejected (test
// keypair)"). Files that exercise licensing replace the compiled key with this
// keypair's public half:
//
//   vi.mock('../services/license-key.js', async () => ({
//       LICENSE_PUBLIC_KEY_PEM: (await import('../../tests/_license.js')).TEST_LICENSE_PUBLIC_KEY_PEM,
//   }));

import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

const pair = generateKeyPairSync('ed25519');

export const TEST_LICENSE_PUBLIC_KEY_PEM = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

const DAY_MS = 86_400_000;

export interface ITestLicense {
    license_id: string;
    customer_name: string;
    org_name: string;
    tier: string;
    seats: number;
    features: string[];
    issued_at: string;
    expires_at: string;
    mode: 'online' | 'offline';
    install_id?: string;
}

export function testLicensePayload(over: Partial<ITestLicense> = {}): ITestLicense {
    return {
        license_id: 'lic-test',
        customer_name: 'Acme',
        org_name: 'Acme Org',
        tier: 'enterprise',
        seats: 10,
        features: ['sso'],
        issued_at: new Date(Date.now() - DAY_MS).toISOString(),
        expires_at: new Date(Date.now() + 365 * DAY_MS).toISOString(),
        mode: 'online',
        ...over,
    };
}

/** Sign `payload` the way the License Portal does (default: the test key). */
export function signLicense(payload: object, key: KeyObject = pair.privateKey): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}`;
}

export function testLicense(over: Partial<ITestLicense> = {}): string {
    return signLicense(testLicensePayload(over));
}

export function daysFrom(base: Date, days: number): Date {
    return new Date(base.getTime() + days * DAY_MS);
}
