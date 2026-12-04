import { generateSecret, generateURI, verifySync } from "otplib";

export function newTotpSecret(): string {
  return generateSecret();
}

export function totpUri(secret: string, accountLabel: string): string {
  return generateURI({ issuer: "Church OS", label: accountLabel, secret });
}

export function verifyTotp(secret: string, token: string): boolean {
  const clean = token.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return false;
  try {
    return verifySync({ secret, token: clean, epochTolerance: 30 }).valid;
  } catch {
    return false;
  }
}
