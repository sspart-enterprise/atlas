#!/usr/bin/env node
// The runner ships as TypeScript run through tsx, like the API (
// `curl` then `npm i -g ./atlas-runner.tgz` needs only Node).
import { register } from 'tsx/esm/api';

register();
await import('../src/cli.ts');
