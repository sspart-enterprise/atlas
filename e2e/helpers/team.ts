import { randomBytes, createHash } from 'node:crypto';
import type { Browser } from '@playwright/test';
import { sql } from './db.js';

// Atlas Enterprise P2: more people than the e2e admin. The e2e install is
// unlicensed (one seat, the admin's), so Admin → Users refuses to add anyone
// and the dev licence's signing key is not in the repo. Colleagues are seeded
// straight into the DB with a live session instead; everything they then do
// goes through the real UI and API.

export interface Person {
    id: string;
    name: string;
    token: string;
}

export function seedPerson(name: string, orgRole: 'admin' | 'member' = 'member'): Person {
    const id = `e2e-${name.toLowerCase()}-${randomBytes(4).toString('hex')}`;
    const token = randomBytes(24).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    sql(
        `INSERT INTO users (id, email, display_name, org_role) VALUES ('${id}', '${id}@e2e.atlas', '${name}', '${orgRole}');` +
            `INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ('${hash}', '${id}', now() + interval '1 day')`
    );
    return { id, name, token };
}

/** A browser context signed in as `person`; its `request` calls the API as them too. */
export function signedInAs(browser: Browser, person: Pick<Person, 'token'>) {
    return browser.newContext({
        storageState: {
            cookies: [
                { name: 'atlas_session', value: person.token, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' },
            ],
            origins: [],
        },
        extraHTTPHeaders: { Origin: 'http://127.0.0.1:6010' },
    });
}

/** Hand the seats back: later specs read the install's seat count. */
export function retire(...people: Array<Pick<Person, 'id'>>) {
    if (people.length === 0) return;
    sql(`UPDATE users SET status = 'deactivated' WHERE id IN (${people.map((p) => `'${p.id}'`).join(', ')})`);
}
