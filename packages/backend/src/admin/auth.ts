// Cookie helpers and development stand-in identity for preview and module admin pages.
// Engine password sign-in and /admin/* web sessions are retired: production admits only
// module-provided identities (such as the reader preview/admin list) and refuses DEV_AUTH_*.
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { config } from "../config.ts";

export interface DevPrincipal {
  name: string;
  dev: true;
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // Other cookies need not be URI-encoded. A malformed value must not break cookie parsing.
    }
  }
  return out;
}

export function cookie(name: string, value: string, maxAgeSeconds: number, secure: boolean, path = "/"): string {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

/** Development's stand-in identity (DEV_AUTH_ROLE=admin); never in production. */
export function devPrincipal(): DevPrincipal | null {
  if (config.devAdmin && config.environmentName !== "production") return { name: config.devAdmin.displayName, dev: true };
  return null;
}

export function actorOf(p: DevPrincipal): string {
  return `dev:${p.name}`;
}

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** Salted scrypt hash for the admin password: scrypt$<salt hex>$<derived hex>. */
export function hashAdminPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, SCRYPT_PARAMS);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function validAdminPasswordHash(hash: string): boolean {
  return /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/.test(hash);
}

export function verifyAdminPassword(password: string, hash: string): boolean {
  if (!validAdminPasswordHash(hash)) return false;
  const [, saltHex, expectedHex] = hash.split("$");
  const expected = Buffer.from(expectedHex!, "hex");
  const derived = scryptSync(password, Buffer.from(saltHex!, "hex"), expected.length, SCRYPT_PARAMS);
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}
