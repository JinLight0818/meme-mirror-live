import type { CameraCategory, TemplateSignalSet } from "../types";

/**
 * IndexedDB store for the personal pack. Stays on this device: nothing here is
 * sent over the network. Metadata and thumbnails live in separate object stores,
 * so loading the pack does not read every thumbnail.
 */
export const PACK_DB_NAME = "meme-mirror-private-pack";
export const PACK_DB_VERSION = 1;
export const ITEMS_STORE = "items";
export const THUMBS_STORE = "thumbs";

/** `meme` is usable. The others are tombstones so a re-import never processes the same file again. */
export type PackStatus = "meme" | "duplicate" | "no-pose" | "too-few";

export interface PackMeta {
  sha: string;
  status: PackStatus;
  /** Display name from the file name. Empty for tombstones. */
  name: string;
  createdAt: number;
  featureModel: string;
  extractorVersion: string;
  width: number;
  height: number;
  hash: [number, number] | null;
  mirror: [number, number] | null;
  categories: CameraCategory[];
  features: TemplateSignalSet | null;
  thumbType: string;
  /** Approximate stored size (thumbnail bytes plus JSON of the metadata). */
  bytes: number;
}

export interface PackThumb {
  sha: string;
  type: string;
  data: ArrayBuffer;
}

export class PackStorageFullError extends Error {
  constructor() {
    super("Хадгалах зай хүрэлцэхгүй байна. Багцыг хэсэгчлэн хадгалсан. Зарим мем устгаад дахин оролдоно уу.");
    this.name = "PackStorageFullError";
  }
}

export function asStorageError(error: unknown): unknown {
  const name = (error as { name?: string } | null)?.name;
  return name === "QuotaExceededError" ? new PackStorageFullError() : error;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(asStorageError(request.error));
  });
}

export class PackStore {
  private constructor(private readonly db: IDBDatabase) {}

  static open(factory: IDBFactory): Promise<PackStore> {
    return new Promise<PackStore>((resolve, reject) => {
      const request = factory.open(PACK_DB_NAME, PACK_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ITEMS_STORE)) db.createObjectStore(ITEMS_STORE, { keyPath: "sha" });
        if (!db.objectStoreNames.contains(THUMBS_STORE)) db.createObjectStore(THUMBS_STORE, { keyPath: "sha" });
      };
      request.onsuccess = () => resolve(new PackStore(request.result));
      request.onerror = () => reject(asStorageError(request.error));
    });
  }

  readAllMeta(): Promise<PackMeta[]> {
    const tx = this.db.transaction(ITEMS_STORE, "readonly");
    return requestToPromise(tx.objectStore(ITEMS_STORE).getAll() as IDBRequest<PackMeta[]>);
  }

  readThumb(sha: string): Promise<PackThumb | undefined> {
    const tx = this.db.transaction(THUMBS_STORE, "readonly");
    return requestToPromise(tx.objectStore(THUMBS_STORE).get(sha) as IDBRequest<PackThumb | undefined>);
  }

  /** Writes metadata and, when given, the thumbnail in one transaction. */
  write(meta: PackMeta, thumb: PackThumb | null): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = this.db.transaction([ITEMS_STORE, THUMBS_STORE], "readwrite");
      } catch (error) {
        reject(asStorageError(error));
        return;
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(asStorageError(tx.error));
      tx.onabort = () => reject(asStorageError(tx.error));
      try {
        tx.objectStore(ITEMS_STORE).put(meta);
        if (thumb) tx.objectStore(THUMBS_STORE).put(thumb);
        else tx.objectStore(THUMBS_STORE).delete(meta.sha);
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // The transaction may already be finished.
        }
        reject(asStorageError(error));
      }
    });
  }

  clear(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction([ITEMS_STORE, THUMBS_STORE], "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(asStorageError(tx.error));
      tx.onabort = () => reject(asStorageError(tx.error));
      tx.objectStore(ITEMS_STORE).clear();
      tx.objectStore(THUMBS_STORE).clear();
    });
  }

  close(): void {
    this.db.close();
  }
}
