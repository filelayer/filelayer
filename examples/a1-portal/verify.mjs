#!/usr/bin/env node
// The template, built as an app builds it: the local package built, the template's dependencies
// installed from its lockfile, a typecheck, and next build with placeholder settings (nothing is
// reached during the build). Needs the network for npm. Run from anywhere: node verify.mjs
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { cwd: here, stdio: 'inherit', env: { ...process.env, ...env } });

run(npm, ['run', 'build', '--prefix', join(here, '..', '..', 'packages', 'a1')]);
run(npm, ['ci', '--no-audit', '--no-fund']);
run(npm, ['run', 'typecheck']);
run('npx', ['next', 'build'], {
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_Y2xlcmsuZXhhbXBsZS5jb20k',
  CLERK_SECRET_KEY: 'sk_test_placeholder_for_the_build_only',
  DATABASE_URL: 'postgres://placeholder@127.0.0.1:1/none',
  S3_ENDPOINT: 'https://s3.placeholder.invalid',
  S3_BUCKET: 'placeholder',
  S3_ACCESS_KEY_ID: 'placeholder',
  S3_SECRET_ACCESS_KEY: 'placeholder',
  FILELAYER_PUBLIC_URL: 'http://localhost:3000',
});
console.log('a1-portal: installed, typechecked and built.');
