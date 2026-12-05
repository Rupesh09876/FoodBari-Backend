import bcrypt from "bcryptjs";

const SALT_ROUNDS = 12;

// Pre-computed dummy bcrypt hash (cost factor 12) for timing-attack mitigation
const DUMMY_HASH = "$2a$12$e80MvQkQc9v09a8o2K4Vf.b3y8t0a9A.1dJ3R3T3E2w6K8u7F4G2m";

/**
 * Hashes a plaintext password using bcrypt with 12 salt rounds.
 */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, SALT_ROUNDS);
}

/**
 * Compares a plaintext password with a bcrypt hash.
 */
export async function comparePassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Performs a dummy bcrypt comparison to neutralize timing attacks
 * when a user lookup finds no account.
 */
export async function dummyPasswordCheck(password: string): Promise<boolean> {
  return bcrypt.compare(password, DUMMY_HASH);
}

