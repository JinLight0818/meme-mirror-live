export const EXTRACTOR_VERSION: string;
export function sha256Hex(value: string | Uint8Array): string;
export function normalizeBox(box: number[]): number[];
export function jobFingerprint(sourceSha256: string, box: number[], featureModel: string): string;
export function orientedSize(meta: { width?: number; height?: number; orientation?: number }): { width: number; height: number };
export function cacheHit(
  row: { key?: string; featureModel?: string; extractorVersion?: string; sourceSha256?: string; jobFingerprint?: string; box?: number[] } | undefined,
  wanted: { key: string; featureModel: string; sourceSha256: string; box: number[]; jobFingerprint: string },
): boolean;
