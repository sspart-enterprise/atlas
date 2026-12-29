// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Sspart Enterprise Private Limited. Additional terms: see NOTICE.
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ATLAS_VERSION } from '../config.js';

const exec = promisify(execFile);
const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url));
// The workspace packages the runner imports travel inside its tarball:
// `npm i -g <url>` cannot resolve `workspace:*`.
const BUNDLED = ['shared', 'mcp'] as const;

interface IPackageJson {
    name: string;
    license: string;
    exports?: unknown;
    dependencies?: Record<string, string>;
}

const readPkg = (dir: string): IPackageJson => JSON.parse(readFileSync(join(PACKAGES, dir, 'package.json'), 'utf8')) as IPackageJson;
const thirdParty = (deps: Record<string, string> = {}) => Object.entries(deps).filter(([, v]) => !v.startsWith('workspace:'));
const noTests = (src: string) => !src.endsWith('.test.ts');

async function build(): Promise<Buffer> {
    const staging = mkdtempSync(join(tmpdir(), 'atlas-runner-pkg-'));
    try {
        const root = join(staging, 'package');
        const runner = readPkg('runner');
        const dependencies: Record<string, string> = Object.fromEntries(thirdParty(runner.dependencies));
        for (const dir of ['bin', 'src']) cpSync(join(PACKAGES, 'runner', dir), join(root, dir), { recursive: true, filter: noTests });
        for (const file of ['LICENSE', 'NOTICE']) cpSync(join(PACKAGES, '..', file), join(root, file));
        for (const dir of BUNDLED) {
            const pkg = readPkg(dir);
            const dest = join(root, 'node_modules', '@atlas', dir);
            cpSync(join(PACKAGES, dir, 'src'), join(dest, 'src'), { recursive: true, filter: noTests });
            // Bundled packages declare no dependencies: theirs are hoisted to the
            // top so npm installs them next to the runner's own.
            writeFileSync(join(dest, 'package.json'), JSON.stringify({ name: pkg.name, version: ATLAS_VERSION, type: 'module', exports: pkg.exports }, null, 2));
            for (const [name, range] of thirdParty(pkg.dependencies)) dependencies[name] ??= range;
        }
        const manifest = {
            name: 'atlas-runner',
            version: ATLAS_VERSION,
            description: 'Runs Atlas jobs on your machine with your own git, gh and AI CLI logins.',
            license: runner.license,
            type: 'module',
            bin: { 'atlas-runner': './bin/atlas-runner.mjs' },
            engines: { node: '>=22' },
            dependencies,
            bundleDependencies: BUNDLED.map((d) => `@atlas/${d}`),
        };
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, 'package.json'), JSON.stringify(manifest, null, 2));
        // The system tar (GNU tar in the image, bsdtar on Windows 10+). A relative
        // path keeps GNU tar from reading `C:` as a remote host.
        const { stdout } = await exec('tar', ['-czf', '-', 'package'], { cwd: staging, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
        return stdout;
    } finally {
        rmSync(staging, { recursive: true, force: true });
    }
}

let tarball: Promise<Buffer> | null = null;

/** The runner package for this server's version, built once per process. */
export function runnerTarball(): Promise<Buffer> {
    tarball ??= build().catch((err: unknown) => {
        tarball = null;
        throw err;
    });
    return tarball;
}
