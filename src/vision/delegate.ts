export type VisionDelegate = "GPU" | "CPU" | "mixed";

/** Report all successfully initialized models, not just the last one. */
export function summarizeDelegates(delegates: ReadonlySet<"GPU" | "CPU">): VisionDelegate {
  return delegates.size > 1 ? "mixed" : delegates.has("GPU") ? "GPU" : "CPU";
}
