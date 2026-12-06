import { readFileSync } from 'node:fs';

/** Read a JSON config file; a missing or broken file gives the defaults. */
export function loadConfig(path, defaults = {}) {
  try {
    const text = readFileSync(path, 'utf8');
    return { ...defaults, ...JSON.parse(text) };
  } catch (err) {
    return { ...defaults };
  }
}

export function parsePort(value, fallback = 3000) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
}
