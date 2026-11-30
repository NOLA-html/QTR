import fs from 'node:fs';
import path from 'node:path';

const REPO_DATA_DIR = path.resolve(process.cwd(), 'data');
const TMP_DATA_DIR = path.resolve('/tmp', 'qtr-data');

let cachedWritableDir: string | null = null;

export function getWritableDataDir(): string {
  if (cachedWritableDir) return cachedWritableDir;

  if (!process.env.VERCEL) {
    try {
      if (!fs.existsSync(REPO_DATA_DIR)) {
        fs.mkdirSync(REPO_DATA_DIR, { recursive: true });
      }
      fs.accessSync(REPO_DATA_DIR, fs.constants.W_OK);
      cachedWritableDir = REPO_DATA_DIR;
      return cachedWritableDir;
    } catch {
      // Fallback to /tmp if deployed on a read-only filesystem
    }
  }

  try {
    if (!fs.existsSync(TMP_DATA_DIR)) {
      fs.mkdirSync(TMP_DATA_DIR, { recursive: true });
    }
    // Seed read-only data files into writable /tmp/qtr-data on first access
    if (fs.existsSync(REPO_DATA_DIR)) {
      for (const fileName of fs.readdirSync(REPO_DATA_DIR)) {
        const src = path.join(REPO_DATA_DIR, fileName);
        const dest = path.join(TMP_DATA_DIR, fileName);
        if (fs.statSync(src).isFile() && !fs.existsSync(dest)) {
          fs.copyFileSync(src, dest);
        }
      }
    }
    cachedWritableDir = TMP_DATA_DIR;
    return cachedWritableDir;
  } catch {
    cachedWritableDir = REPO_DATA_DIR;
    return cachedWritableDir;
  }
}

export function getReadableDataPath(fileName: string): string {
  const writable = path.join(getWritableDataDir(), fileName);
  if (fs.existsSync(writable)) return writable;
  return path.join(REPO_DATA_DIR, fileName);
}

export function getWritableDataPath(fileName: string): string {
  return path.join(getWritableDataDir(), fileName);
}

export function isUsingEphemeralStorage(): boolean {
  return getWritableDataDir() !== REPO_DATA_DIR;
}

export function isReadOnlyDeployment(): boolean {
  return isUsingEphemeralStorage();
}
