import crypto from "node:crypto";
import fs from "node:fs";
import sharp from "sharp";
import { dataPath } from "./paths";

/** Uploaded photos are stored under names the server makes up; nothing a visitor types reaches the disk. */
const NAME = /^[a-f0-9]{24}\.webp$/;
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const dir = () => dataPath("uploads");

/** A picture a page may show: one uploaded here, or one of the photos that ship with the site. */
export const isOwnImage = (src: string) => /^\/u\/[a-f0-9]{24}\.webp$/.test(src) || /^\/img\/[\w\-]+(\/[\w\-]+)*\.(jpe?g|png|webp)$/.test(src);

/**
 * Re-encode whatever was uploaded as a web-sized picture. Decoding and
 * writing it afresh drops location data from phone photos and anything that
 * is not really an image. Throws when the bytes are not a picture.
 */
export async function saveImage(bytes: Buffer): Promise<string> {
  const out = await sharp(bytes, { limitInputPixels: 60_000_000 }).rotate()
    .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
  const name = crypto.randomBytes(12).toString("hex") + ".webp";
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(dataPath("uploads", name), out);
  return `/u/${name}`;
}

export function readUpload(name: string): Buffer | null {
  if (!NAME.test(name)) return null;
  try {
    return fs.readFileSync(dataPath("uploads", name));
  } catch {
    return null;
  }
}

// ---- payment screenshots ----
// These show a customer's bank details. They live in their own folder, which no public address serves.

const receiptPath = (name: string) => dataPath("receipts", name);

/** Keep a payment screenshot. Re-encoded like any upload; tall phone screenshots stay readable. */
export async function saveReceipt(bytes: Buffer): Promise<string> {
  const out = await sharp(bytes, { limitInputPixels: 60_000_000 }).rotate()
    .resize({ width: 1400, height: 3200, fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
  const name = crypto.randomBytes(12).toString("hex") + ".webp";
  fs.mkdirSync(dataPath("receipts"), { recursive: true });
  fs.writeFileSync(receiptPath(name), out);
  return name;
}

export function readReceipt(name: string): Buffer | null {
  if (!NAME.test(name)) return null;
  try {
    return fs.readFileSync(receiptPath(name));
  } catch {
    return null;
  }
}

export function dropReceipt(name: string | null | undefined) {
  if (!name || !NAME.test(name)) return;
  try {
    fs.unlinkSync(receiptPath(name));
  } catch { /* already gone */ }
}
