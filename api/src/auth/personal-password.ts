import * as bcrypt from 'bcrypt';
import { createHash } from 'node:crypto';

// Explicit prefix distinguishes prehashed passwords from historical bcrypt hashes.
export async function hashPersonalPassword(password: string) {
  return 'sha256-bcrypt$' + await bcrypt.hash(createHash('sha256').update(password, 'utf8').digest('hex'), 12);
}
export async function verifyPersonalPassword(password: string, hash: string) {
  return hash.startsWith('sha256-bcrypt$')
    ? bcrypt.compare(createHash('sha256').update(password, 'utf8').digest('hex'), hash.slice(14))
    : bcrypt.compare(password, hash);
}
