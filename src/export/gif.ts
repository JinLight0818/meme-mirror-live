/**
 * Small, dependency-free GIF89a encoder used for the "short loop" export.
 * It produces a real multi-frame animation (LZW-compressed indexed frames),
 * not an animated WebP renamed to .gif.
 */

export interface GifFrame {
  /** RGBA pixels, length = width * height * 4. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
  delayMs: number;
}

type RGB = [number, number, number];

interface ColorBox {
  colors: RGB[];
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
}

function colorRange(colors: RGB[]): Omit<ColorBox, "colors"> {
  let rMin = 255;
  let rMax = 0;
  let gMin = 255;
  let gMax = 0;
  let bMin = 255;
  let bMax = 0;
  for (const [r, g, b] of colors) {
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
    if (g < gMin) gMin = g;
    if (g > gMax) gMax = g;
    if (b < bMin) bMin = b;
    if (b > bMax) bMax = b;
  }
  return { rMin, rMax, gMin, gMax, bMin, bMax };
}

function boxScore(box: ColorBox): number {
  const range = Math.max(box.rMax - box.rMin, box.gMax - box.gMin, box.bMax - box.bMin);
  return range * Math.sqrt(box.colors.length);
}

function averageColor(colors: RGB[]): RGB {
  let r = 0;
  let g = 0;
  let b = 0;
  for (const c of colors) {
    r += c[0];
    g += c[1];
    b += c[2];
  }
  const n = Math.max(1, colors.length);
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

function medianCut(frames: GifFrame[], maxColors = 256): RGB[] {
  const totalPixels = frames.reduce((sum, f) => sum + f.width * f.height, 0);
  const step = Math.max(1, Math.floor(totalPixels / 70_000));
  const sample: RGB[] = [];
  for (const frame of frames) {
    const data = frame.data;
    for (let i = 0, p = 0; i < data.length; i += 4 * step, p += step) {
      const x = p % frame.width;
      const y = Math.floor(p / frame.width);
      if (x >= frame.width || y >= frame.height) continue;
      sample.push([data[i], data[i + 1], data[i + 2]]);
    }
  }
  if (!sample.length) return [[0, 0, 0]];
  let boxes: ColorBox[] = [{ colors: sample, ...colorRange(sample) }];
  while (boxes.length < maxColors) {
    let bestIndex = -1;
    let bestScore = 0;
    boxes.forEach((box, index) => {
      if (box.colors.length < 2) return;
      const score = boxScore(box);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });
    if (bestIndex < 0) break;
    const box = boxes[bestIndex];
    const ranges = [
      { channel: 0, span: box.rMax - box.rMin },
      { channel: 1, span: box.gMax - box.gMin },
      { channel: 2, span: box.bMax - box.bMin },
    ].sort((a, b) => b.span - a.span);
    const channel = ranges[0].channel;
    const sorted = box.colors.slice().sort((a, b) => a[channel] - b[channel]);
    const mid = Math.max(1, Math.floor(sorted.length / 2));
    const left = sorted.slice(0, mid);
    const right = sorted.slice(mid);
    if (!left.length || !right.length) break;
    boxes.splice(bestIndex, 1, { colors: left, ...colorRange(left) }, { colors: right, ...colorRange(right) });
  }
  const palette = boxes.map((box) => averageColor(box.colors)).slice(0, maxColors);
  while (palette.length < maxColors) palette.push(palette[palette.length - 1] ?? [0, 0, 0]);
  return palette;
}

function buildLut(palette: RGB[]): Uint8Array {
  // 32×32×32 RGB lookup avoids 256 comparisons per pixel while keeping the
  // median-cut palette (much better skin/photo tones than a fixed web cube).
  const lut = new Uint8Array(32 * 32 * 32);
  for (let r = 0; r < 32; r++) {
    for (let g = 0; g < 32; g++) {
      for (let b = 0; b < 32; b++) {
        const rr = Math.round((r / 31) * 255);
        const gg = Math.round((g / 31) * 255);
        const bb = Math.round((b / 31) * 255);
        let best = 0;
        let bestDistance = Infinity;
        for (let i = 0; i < palette.length; i++) {
          const [pr, pg, pb] = palette[i];
          const dr = rr - pr;
          const dg = gg - pg;
          const db = bb - pb;
          const d = dr * dr + dg * dg + db * db;
          if (d < bestDistance) {
            bestDistance = d;
            best = i;
          }
        }
        lut[(r << 10) | (g << 5) | b] = best;
      }
    }
  }
  return lut;
}

function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = endCode + 1;
  let dictionary = new Int32Array(1 << 20).fill(-1);
  const bytes: number[] = [];
  let bitBuffer = 0;
  let bitCount = 0;

  const write = (code: number) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitBuffer & 0xff);
      bitBuffer >>>= 8;
      bitCount -= 8;
    }
  };

  write(clearCode);
  let prefix = indices[0] ?? 0;
  for (let i = 1; i < indices.length; i++) {
    const pixel = indices[i];
    const key = (prefix << 8) | pixel;
    const found = dictionary[key];
    if (found >= 0) {
      prefix = found;
      continue;
    }
    write(prefix);
    // GIF raises the code width only after emitting the code that follows the
    // entry which made the table full. Doing it immediately after the insertion
    // is one code early and breaks strict decoders (Pillow/ffmpeg).
    if (nextCode > (1 << codeSize) - 1 && codeSize < 12) codeSize++;
    if (nextCode < 4096) {
      dictionary[key] = nextCode++;
    } else {
      write(clearCode);
      dictionary = new Int32Array(1 << 20).fill(-1);
      codeSize = minCodeSize + 1;
      nextCode = endCode + 1;
    }
    prefix = pixel;
  }
  write(prefix);
  write(endCode);
  if (bitCount > 0) bytes.push(bitBuffer & 0xff);

  const out: number[] = [minCodeSize];
  for (let i = 0; i < bytes.length; i += 255) {
    const chunk = bytes.slice(i, i + 255);
    out.push(chunk.length, ...chunk);
  }
  out.push(0);
  return Uint8Array.from(out);
}

function writeU16(out: number[], value: number) {
  out.push(value & 0xff, (value >> 8) & 0xff);
}

function ascii(out: number[], text: string) {
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
}

export function encodeGif(frames: GifFrame[], loop = 0): Uint8Array {
  if (!frames.length) throw new Error("GIF requires at least one frame.");
  const width = frames[0].width;
  const height = frames[0].height;
  if (!width || !height) throw new Error("GIF frame has no dimensions.");
  for (const frame of frames) {
    if (frame.width !== width || frame.height !== height) throw new Error("All GIF frames must have the same size.");
    if (frame.data.length !== width * height * 4) throw new Error("GIF frame pixel buffer has the wrong length.");
  }
  const palette = medianCut(frames, 256);
  const lut = buildLut(palette);
  const indexed: Uint8Array[] = frames.map((frame) => {
    const out = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < frame.data.length; i += 4, p++) {
      out[p] = lut[((frame.data[i] >> 3) << 10) | ((frame.data[i + 1] >> 3) << 5) | (frame.data[i + 2] >> 3)];
    }
    return out;
  });

  const out: number[] = [];
  ascii(out, "GIF89a");
  writeU16(out, width);
  writeU16(out, height);
  out.push(0xf7, 0, 0); // global table, 8-bit color resolution, 256 colors
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = palette[i] ?? [0, 0, 0];
    out.push(r, g, b);
  }
  // NETSCAPE2.0 looping extension.
  out.push(0x21, 0xff, 0x0b);
  ascii(out, "NETSCAPE2.0");
  out.push(0x03, 0x01);
  writeU16(out, loop);
  out.push(0x00);

  frames.forEach((frame, i) => {
    out.push(0x21, 0xf9, 0x04, 0x04);
    writeU16(out, Math.max(2, Math.round(frame.delayMs / 10)));
    out.push(0x00, 0x00);
    out.push(0x2c);
    writeU16(out, 0);
    writeU16(out, 0);
    writeU16(out, width);
    writeU16(out, height);
    out.push(0x00);
    const compressed = lzwEncode(indexed[i], 8);
    for (let j = 0; j < compressed.length; j++) out.push(compressed[j]);
  });
  out.push(0x3b);
  return Uint8Array.from(out);
}
