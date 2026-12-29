// Download and normalize live YouTube thumbnails into vertical 9:16 JPEG covers
// suitable for Instagram Graph API's `cover_url` parameter on REELS.
import sharp from 'sharp';
import { hostImagePublicly } from '../threads-publisher.mjs';

const COVER_W = 1080;
const COVER_H = 1920;
const BLACK_PEAK_MAX = 14;
const BLACK_AVG_MAX = 6;

function isDarkLine(data, width, height, channels, axis, index) {
  let maxLum = 0;
  let sumLum = 0;
  const count = axis === 'col' ? height : width;
  for (let i = 0; i < count; i++) {
    const x = axis === 'col' ? index : i;
    const y = axis === 'col' ? i : index;
    const off = (y * width + x) * channels;
    const lum = Math.max(data[off], data[off + 1], data[off + 2]);
    if (lum > maxLum) maxLum = lum;
    if (maxLum >= BLACK_PEAK_MAX) return false;
    sumLum += lum;
  }
  return (sumLum / Math.max(1, count)) < BLACK_AVG_MAX;
}

/** Detect outer solid-black pillarbox/letterbox bars without cropping dark scenes. */
export function findBlackBarBox(data, width, height, channels = 3) {
  let left = 0;
  let right = width - 1;
  let top = 0;
  let bottom = height - 1;

  while (left < right && isDarkLine(data, width, height, channels, 'col', left)) left++;
  while (right > left && isDarkLine(data, width, height, channels, 'col', right)) right--;
  while (top < bottom && isDarkLine(data, width, height, channels, 'row', top)) top++;
  while (bottom > top && isDarkLine(data, width, height, channels, 'row', bottom)) bottom--;

  const cropW = right - left + 1;
  const cropH = bottom - top + 1;
  if (cropW < Math.max(16, width * 0.25) || cropH < Math.max(16, height * 0.25)) {
    return { left: 0, top: 0, width, height };
  }
  return { left, top, width: cropW, height: cropH };
}

/** Convert any live YouTube thumbnail image into a crisp 1080x1920 9:16 JPEG buffer. */
export async function prepareIgCoverBuffer(inputBuffer) {
  const { data, info } = await sharp(inputBuffer)
    .rotate()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const box = findBlackBarBox(data, info.width, info.height, info.channels);
  let pipe = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
  if (box.left > 0 || box.top > 0 || box.width < info.width || box.height < info.height) {
    pipe = pipe.extract(box);
  }
  return pipe
    .resize(COVER_W, COVER_H, { fit: 'cover', position: 'centre' })
    .jpeg({ quality: 92 })
    .toBuffer();
}

/**
 * Download `thumbnailUrl`, convert to 9:16 JPEG, and host on a public HTTPS URL
 * via the 3 free temp hosts (`uguu.se`, `catbox.moe`, `x0.at`). If those fail,
 * fall back to `fallbackUrl` (YouTube's public `shortsAspectRatio` URL) before
 * returning null (which lets IG fall back to a video frame).
 */
export async function resolveIgCoverUrl(thumbnailUrl, { fallbackUrl = null, fetchImpl = fetch, hostFn = hostImagePublicly } = {}) {
  const url = String(thumbnailUrl || '').trim();
  const directFallback = String(fallbackUrl || '').trim();
  const validFallback = /^https?:\/\//i.test(directFallback) ? directFallback : null;
  if (/^https?:\/\//i.test(url)) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      if (res.ok) {
        const raw = Buffer.from(await res.arrayBuffer());
        if (raw.length) {
          const coverBuf = await prepareIgCoverBuffer(raw);
          const hosted = await hostFn(coverBuf, 'image/jpeg', 'cover.jpg');
          if (/^https?:\/\//i.test(String(hosted || ''))) return hosted;
        }
      }
    } catch {
      // fall through to direct YouTube shortsAspectRatio fallback
    }
  }
  return validFallback;
}
