// The License Portal's Ed25519 public key, compiled into the server build
// (spec §4.1). There is deliberately no env var, setting or route to replace
// it: whoever could swap the key could mint their own licences. Tests replace
// this module with `vi.mock`.
//
// This is the DEVELOPMENT key. Its private half is kept outside the repo
// (`~/.atlas-license-dev/license-dev-private.pem` on the machine that
// generated it; `pnpm -F @atlas/api exec tsx src/scripts/sign-dev-license.ts`
// signs with it). Replace it with the portal's production key before the
// first customer build.
export const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEASvHMnLA0t9tolDYvIwf2uS7LiTMJSbeTmU9bU0TYgIE=
-----END PUBLIC KEY-----
`;
