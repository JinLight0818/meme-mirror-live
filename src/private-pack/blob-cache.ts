/**
 * Object URLs for personal thumbnails. Thumbnails are loaded from IndexedDB only
 * when shown or preloaded, and at most `maxCached` URLs are alive at once, so a
 * 1000-meme pack does not keep 1000 decoded images in memory.
 */
export class ThumbUrlCache {
  private readonly urls = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string | null>>();
  private generation = 0;
  private loadCount = 0;

  constructor(
    private readonly load: (sha: string) => Promise<Blob | null>,
    private readonly maxCached: number,
    private readonly createUrl: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
    private readonly revokeUrl: (url: string) => void = (url) => URL.revokeObjectURL(url),
  ) {}

  get size(): number {
    return this.urls.size;
  }

  /** Thumbnail reads from storage since the cache was created. */
  get loads(): number {
    return this.loadCount;
  }

  /** The URL when it is already loaded. Marks it as recently used. */
  peek(sha: string): string | null {
    const url = this.urls.get(sha);
    if (url === undefined) return null;
    this.urls.delete(sha);
    this.urls.set(sha, url);
    return url;
  }

  url(sha: string): Promise<string | null> {
    const cached = this.peek(sha);
    if (cached !== null) return Promise.resolve(cached);
    const inFlight = this.pending.get(sha);
    if (inFlight) return inFlight;
    const generation = this.generation;
    this.loadCount++;
    const promise = this.load(sha).then(
      (blob) => {
        if (this.pending.get(sha) === promise) this.pending.delete(sha);
        if (!blob || generation !== this.generation) return null;
        const existing = this.peek(sha);
        if (existing !== null) return existing;
        const url = this.createUrl(blob);
        this.urls.set(sha, url);
        this.evict();
        return url;
      },
      (error: unknown) => {
        if (this.pending.get(sha) === promise) this.pending.delete(sha);
        throw error;
      },
    );
    this.pending.set(sha, promise);
    return promise;
  }

  /** Revokes every URL. Loads that are still in flight will not publish their URL. */
  clear(): void {
    this.generation++;
    for (const url of this.urls.values()) this.revokeUrl(url);
    this.urls.clear();
    this.pending.clear();
  }

  private evict(): void {
    while (this.urls.size > this.maxCached) {
      const oldest = this.urls.keys().next().value as string | undefined;
      if (oldest === undefined) return;
      const url = this.urls.get(oldest);
      this.urls.delete(oldest);
      if (url !== undefined) this.revokeUrl(url);
    }
  }
}
