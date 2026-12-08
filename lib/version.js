import { readFileSync } from 'node:fs';

let cached = '';

export function getAppVersion() {
  if (!cached) {
    try {
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
      cached = String(pkg.version || '1.0.0');
    } catch {
      cached = '1.0.0';
    }
  }
  return cached;
}
