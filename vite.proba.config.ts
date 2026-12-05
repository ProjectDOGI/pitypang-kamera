// A Pitypang próbaoldal statikus buildje (szerver nélkül). BASE=/alkonyvtar/ ha nem gyökérben fut.
import { execFileSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: 'src/proba',
  base: process.env.BASE ?? '/',
  publicDir: false,
  build: { outDir: '../../dist/proba', emptyOutDir: true },
  plugins: [{
    name: 'proba-assets',
    closeBundle() {
      cpSync(path('./node_modules/@litertjs/core/wasm/'), path('./dist/proba/wasm/'), { recursive: true });
      cpSync(path('./src/client/public/models/'), path('./dist/proba/models/'), { recursive: true });
      cpSync(path('./LICENSE'), path('./dist/proba/LICENSE'));
      execFileSync('node', [path('./scripts/third-party-notices.mjs'), '--client-only', path('./dist/proba/THIRD-PARTY-NOTICES.txt')]);
    },
  }],
});
