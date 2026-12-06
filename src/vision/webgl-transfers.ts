export interface WebglTransfers {
  uploadFromCpu: number;
  uploadFromImage: number;
  readbackToCpu: number;
  readPixelsToBuffer: number;
}

/** Counts WebGL API commands. The browser may import images without a physical copy. */
export function monitorWebglTransfers(): (() => WebglTransfers) | null {
  if (typeof WebGL2RenderingContext === "undefined") return null;
  const prototype = WebGL2RenderingContext.prototype;
  const counts: WebglTransfers = { uploadFromCpu: 0, uploadFromImage: 0, readbackToCpu: 0, readPixelsToBuffer: 0 };
  const wrap = (name: keyof WebGL2RenderingContext, count: (args: unknown[]) => void) => {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
    if (typeof descriptor?.value !== "function" || !descriptor.writable) return;
    const original = descriptor.value as (...args: unknown[]) => unknown;
    Object.defineProperty(prototype, name, {
      ...descriptor,
      value(this: WebGL2RenderingContext, ...args: unknown[]) {
        const result = Reflect.apply(original, this, args);
        count(args);
        return result;
      },
    });
  };
  const textureSource = (source: unknown) => {
    if (ArrayBuffer.isView(source)) counts.uploadFromCpu++;
    else if (source && typeof source === "object") counts.uploadFromImage++;
  };
  wrap("texImage2D", (args) => textureSource(args[args.length >= 9 ? 8 : 5]));
  wrap("texSubImage2D", (args) => textureSource(args[args.length >= 9 ? 8 : 6]));
  wrap("readPixels", (args) => {
    if (ArrayBuffer.isView(args[6])) counts.readbackToCpu++;
    else if (typeof args[6] === "number") counts.readPixelsToBuffer++;
  });
  wrap("getBufferSubData", (args) => {
    if (ArrayBuffer.isView(args[2])) counts.readbackToCpu++;
  });
  return () => {
    const current = { ...counts };
    counts.uploadFromCpu = 0;
    counts.uploadFromImage = 0;
    counts.readbackToCpu = 0;
    counts.readPixelsToBuffer = 0;
    return current;
  };
}
