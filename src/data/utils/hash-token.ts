import * as crypto from "crypto";

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function hmacSha256Hex(key: string, value: string): string {
  return crypto.createHmac("sha256", key).update(value).digest("hex");
}
