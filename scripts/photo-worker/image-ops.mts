// Sharp-based image operations for the photo worker: real dimensions/format,
// SHA-256, perceptual signature (dHash + coarse colour grid) and the ~2560 px master.
import { createHash } from "node:crypto";
import sharp from "sharp";
import { MASTER_WIDTH } from "@/lib/photo-collector/shared";

export type Probe = { width: number; height: number; format: string };

/** Formats we keep. SVG/GIF are UI assets in practice; TIFF/BMP get re-encoded to JPEG. */
const KEEP_FORMATS = new Set(["jpeg", "png", "webp", "avif", "tiff"]);

export async function probeImage(buf: Buffer): Promise<Probe> {
  const meta = await sharp(buf, { failOn: "none" }).metadata();
  let width = meta.width ?? 0;
  let height = meta.height ?? 0;
  if ((meta.orientation ?? 1) >= 5) [width, height] = [height, width]; // EXIF-rotated
  if (width <= 0 || height <= 0) throw new Error("a kép méretei nem olvashatók");
  // sharp reports AVIF as heif/av1; HEIC (hevc) is not web-displayable → rejected
  const format = meta.format === "heif" ? (meta.compression === "av1" ? "avif" : "heic") : meta.format ?? "unknown";
  if (!KEEP_FORMATS.has(format)) throw new Error(`nem támogatott formátum: ${format}`);
  return { width, height, format };
}

export function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export type Signature = { dhash: string; colors: string };

/**
 * dHash (9×8 grayscale, 64 bits → 16 hex) for structure + 6×6 RGB grid for colour.
 * Transparent PNG renders are flattened on white first.
 */
export async function visualSignature(buf: Buffer): Promise<Signature> {
  const base = () => sharp(buf, { failOn: "none" }).rotate().flatten({ background: "#ffffff" });
  const gray = await base().resize(9, 8, { fit: "fill" }).grayscale().raw().toBuffer();
  let bits = "";
  for (let r = 0; r < 8; r++) {
    // small margin: flat areas (sky, studio walls) don't flip bits on resampling noise
    for (let c = 0; c < 8; c++) bits += gray[r * 9 + c] > gray[r * 9 + c + 1] + 3 ? "1" : "0";
  }
  let dhash = "";
  for (let i = 0; i < 64; i += 4) dhash += Number.parseInt(bits.slice(i, i + 4), 2).toString(16);
  const rgb = await base().resize(6, 6, { fit: "fill" }).removeAlpha().raw().toBuffer();
  return { dhash, colors: rgb.toString("hex") };
}

export type Master = { buf: Buffer; width: number; height: number; format: string; resized: boolean };

/** Downscale masters wider than MASTER_WIDTH to exactly that width, same format, high quality. */
export async function makeMaster(buf: Buffer, probe: Probe): Promise<Master> {
  const needsResize = probe.width > MASTER_WIDTH;
  const needsReencode = probe.format === "tiff";
  if (!needsResize && !needsReencode) return { buf, width: probe.width, height: probe.height, format: probe.format, resized: false };
  let img = sharp(buf, { failOn: "none" }).rotate();
  if (needsResize) img = img.resize({ width: MASTER_WIDTH, withoutEnlargement: true });
  let format = probe.format;
  switch (format) {
    case "jpeg":
      img = img.jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: "4:4:4" });
      break;
    case "webp":
      img = img.webp({ quality: 90, effort: 5 });
      break;
    case "avif":
    case "heif":
      format = "avif";
      img = img.avif({ quality: 72, effort: 5 });
      break;
    case "png":
      img = img.png({ compressionLevel: 9 });
      break;
    default:
      format = "jpeg";
      img = img.jpeg({ quality: 90, mozjpeg: true });
  }
  const { data, info } = await img.toBuffer({ resolveWithObject: true });
  return { buf: data, width: info.width, height: info.height, format, resized: needsResize };
}
