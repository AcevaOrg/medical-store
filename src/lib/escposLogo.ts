/*
 * Turns a logo into the bytes a thermal printer prints as a picture (ESC/POS "GS v 0" raster).
 * The conversion from pixels is pure (and tested); only reading the picture needs a browser canvas.
 */

/** GS v 0: print a black-and-white picture. `gray` is one value (0 = black, 255 = white) per pixel, row by row. */
export function rasterBytes(gray: ArrayLike<number>, width: number, height: number, threshold = 128): Uint8Array {
  const widthBytes = Math.ceil(width / 8);
  const out = new Uint8Array(8 + widthBytes * height);
  out.set([0x1d, 0x76, 0x30, 0x00, widthBytes & 0xff, widthBytes >> 8, height & 0xff, height >> 8]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (gray[y * width + x] < threshold) out[8 + y * widthBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

/** Biggest picture sent: bigger logos only slow the receipt down. */
const MAX_HEIGHT = 140;

/** Reads a picture (data URL) and returns its print bytes, no wider than `maxWidth` dots. */
export async function logoToRaster(dataUrl: string, maxWidth: number): Promise<Uint8Array> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The logo could not be read'));
    img.src = dataUrl;
  });
  const scale = Math.min(1, maxWidth / image.width, MAX_HEIGHT / image.height);
  const width = Math.max(8, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas');
  ctx.fillStyle = '#fff'; // transparent parts print as white
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] * 299 + data[i * 4 + 1] * 587 + data[i * 4 + 2] * 114) / 1000;
  return rasterBytes(gray, width, height);
}
