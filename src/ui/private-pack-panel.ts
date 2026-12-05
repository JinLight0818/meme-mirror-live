import { PACK_LIMIT, PackImport, isSupportedImage, type ImportProgress } from "../private-pack/import";
import type { PrivatePack } from "../private-pack/manager";
import { browserImportDeps, type PreparedImage } from "../private-pack/pipeline";
import { StillExtractor } from "../private-pack/still-extractor";
import { PackStorageFullError } from "../private-pack/store";
import { privateNameFromFile } from "./private-pack";

/** The one privacy line shown in the pack dialog. */
export const PACK_PRIVACY_LINE = "Зургууд зөвхөн таны төхөөрөмжид хадгалагдана";

const DELETE_CONFIRM = "Багц дахь бүх мемийг энэ төхөөрөмжөөс устгах уу? Буцаах боломжгүй.";

/** Button shown in the camera controls. The panel is mounted onto it by mountPackPanel. */
export function packButtonHtml(): string {
  return `<button class="secondary-btn pack-open-btn" id="packBtn" type="button" aria-haspopup="dialog">Миний мемүүд</button>`;
}

function dialogHtml(): string {
  return `
    <dialog class="pack-dialog" id="packDialog" aria-labelledby="packTitle">
      <div class="dialog-head"><h2 id="packTitle">Миний мемүүд</h2><button class="text-btn" id="packClose" type="button">Хаах</button></div>
      <div class="dialog-body pack-body">
      <p class="pack-privacy">${PACK_PRIVACY_LINE}</p>
      <p class="pack-size" id="packSize"></p>
      <p class="pack-status" id="packStatus" role="status" aria-live="polite"></p>
      <div class="pack-progress" id="packProgress" hidden>
        <div class="pack-bar" aria-hidden="true"><span id="packBar"></span></div>
        <p class="pack-count"><strong id="packCount"></strong></p>
        <p class="pack-counts" id="packCounts"></p>
      </div>
      <div class="pack-actions">
        <label class="secondary-btn pack-pick">Зураг сонгох
          <input type="file" id="packFiles" accept="image/jpeg,image/png,image/webp" multiple hidden />
        </label>
        <label class="secondary-btn pack-pick">Хавтас сонгох
          <input type="file" id="packFolder" accept="image/jpeg,image/png,image/webp" multiple hidden webkitdirectory />
        </label>
        <button class="secondary-btn" id="packCancel" type="button" hidden>Цуцлах</button>
        <button class="primary-btn" id="packResume" type="button" hidden>Үргэлжлүүлэх</button>
      </div>
      <label class="pack-mix"><input type="checkbox" id="packMix" /> Нийтийн мемтэй хольж хайх</label>
      <div class="pack-danger"><button class="danger-btn" id="packDelete" type="button">Багцыг устгах</button></div>
      </div>
    </dialog>`;
}

function el<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`Хувийн багцын элемент олдсонгүй: ${selector}`);
  return found;
}

export interface PackPanelHandle {
  destroy(): void;
}

/**
 * Connects the pack button and its dialog to the pack. Imports run one file at a time in the
 * still worker, so the camera worker keeps its own queue. The still worker is kept only while
 * a batch is running or cancelled.
 */
export function mountPackPanel(root: ParentNode, pack: PrivatePack, base: string): PackPanelHandle {
  const button = el<HTMLButtonElement>(root, "#packBtn");
  const wrapper = document.createElement("div");
  wrapper.innerHTML = dialogHtml();
  const dialog = el<HTMLDialogElement>(wrapper, "#packDialog");
  document.body.append(dialog);

  const ui = {
    size: el<HTMLElement>(dialog, "#packSize"),
    status: el<HTMLElement>(dialog, "#packStatus"),
    progress: el<HTMLElement>(dialog, "#packProgress"),
    bar: el<HTMLElement>(dialog, "#packBar"),
    count: el<HTMLElement>(dialog, "#packCount"),
    counts: el<HTMLElement>(dialog, "#packCounts"),
    files: el<HTMLInputElement>(dialog, "#packFiles"),
    folder: el<HTMLInputElement>(dialog, "#packFolder"),
    cancel: el<HTMLButtonElement>(dialog, "#packCancel"),
    resume: el<HTMLButtonElement>(dialog, "#packResume"),
    mix: el<HTMLInputElement>(dialog, "#packMix"),
    remove: el<HTMLButtonElement>(dialog, "#packDelete"),
    close: el<HTMLButtonElement>(dialog, "#packClose"),
  };

  let importer: PackImport<File, PreparedImage> | null = null;
  let extractor: StillExtractor | null = null;
  let last: ImportProgress | null = null;
  let message = "";
  let destroyed = false;

  const running = () => last?.state === "running";

  function setMessage(text: string): void {
    message = text;
    render();
  }

  function render(): void {
    const count = pack.usableCount();
    const limit = pack.limit;
    const unavailable = !pack.available;
    const loading = unavailable && !pack.unavailableReason;
    const busy = running();

    button.textContent = busy && last
      ? `Миний мемүүд · ${last.processed} / ${last.total}`
      : count
        ? `Миний мемүүд (${count})`
        : "Миний мемүүд";

    ui.size.textContent = loading
      ? "Багцыг ачаалж байна…"
      : unavailable
        ? `Энэ хөтөч дээр хувийн багц хадгалах боломжгүй: ${pack.unavailableReason ?? ""}`
        : `Багцад ${count} мем · дээд тал ${limit}`;

    const p = last;
    ui.progress.hidden = !p || p.state === "idle";
    if (p && p.state !== "idle") {
      ui.count.textContent = `${p.processed} / ${p.total}`;
      ui.bar.style.width = p.total ? `${Math.round((p.processed / p.total) * 100)}%` : "0%";
      const parts = [
        `Нэмсэн ${p.added}`,
        `давхардсан ${p.duplicates}`,
        `нүүр, гар, бие илрээгүй ${p.noPose}`,
        `шинж хангалтгүй ${p.tooFew}`,
        `уншигдаагүй ${p.errors}`,
      ];
      if (p.unsupported) parts.push(`дэмжигдээгүй формат ${p.unsupported} (алгасав)`);
      ui.counts.textContent = parts.join(" · ");
    }

    ui.status.textContent = message;
    ui.cancel.hidden = !busy;
    ui.resume.hidden = p?.state !== "cancelled";
    ui.files.disabled = ui.folder.disabled = busy || unavailable || loading;
    ui.remove.disabled = busy || unavailable || loading || (count === 0 && !importer);
    ui.mix.checked = pack.mix;
    ui.mix.disabled = count === 0 || unavailable;
    button.dataset.state = busy ? "busy" : count ? "ready" : "empty";
  }

  function onProgress(progress: ImportProgress): void {
    last = progress;
    render();
  }

  /** Runs after a batch ends. A cancelled batch keeps the still worker for resume. */
  function afterRun(): void {
    const state = importer?.snapshot.state;
    if (state === "cancelled") {
      setMessage("Цуцлагдсан. «Үргэлжлүүлэх» дарвал үлдсэн зургаас үргэлжилнэ.");
      return;
    }
    if (state === "running") return;
    extractor?.destroy();
    extractor = null;
    if (state === "done") setMessage(`Бэлэн. Нэмсэн ${last?.added ?? 0}, давхардсан ${last?.duplicates ?? 0}.`);
    else if (state === "full") setMessage(`Багц дээд тал ${PACK_LIMIT} мем. Үлдсэн зургууд нэмэгдээгүй.`);
    else if (state === "storage-full") setMessage(new PackStorageFullError().message);
    else if (state === "failed") setMessage("Шинжилгээ олон удаа алдаатай байсан тул зогсоолоо. Хуудсаа дахин ачаалаад оролдоно уу.");
    render();
  }

  function startBatch(files: File[], unsupported: number): void {
    extractor ??= new StillExtractor(base);
    importer = new PackImport<File, PreparedImage>(browserImportDeps(pack, extractor), onProgress);
    const batch = files.map((file, index) => ({ file, name: privateNameFromFile(file.name, index) }));
    message = "";
    void importer.start(batch, unsupported).then(afterRun);
    render();
  }

  function onPicked(input: HTMLInputElement): void {
    const picked = Array.from(input.files ?? []);
    input.value = "";
    if (!picked.length) return;
    if (running()) {
      setMessage("Одоо багц боловсруулж байна. Дуусгаад дахин сонгоно уу.");
      return;
    }
    const supported = picked.filter((file) => isSupportedImage(file.name, file.type));
    const unsupported = picked.length - supported.length;
    if (!supported.length) {
      setMessage("jpg, png эсвэл webp зураг сонгоогүй байна.");
      return;
    }
    startBatch(supported, unsupported);
  }

  const onButton = () => {
    dialog.showModal();
    render();
  };
  const onCancel = () => {
    if (!running()) return;
    importer?.cancel();
    setMessage("Цуцлаж байна… одоогийн зураг дуусна.");
  };
  const onResume = () => {
    const done = importer?.resume();
    if (!done) return;
    message = "";
    void done.then(afterRun);
    render();
  };
  const onDelete = async () => {
    if (running()) return;
    if (!globalThis.confirm(DELETE_CONFIRM)) return;
    try {
      await pack.clear();
      importer = null;
      last = null;
      extractor?.destroy();
      extractor = null;
      setMessage("Багц устгагдлаа.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Багцыг устгаж чадсангүй.");
    }
  };
  const onMix = () => pack.setMix(ui.mix.checked);
  const onPickFiles = () => onPicked(ui.files);
  const onPickFolder = () => onPicked(ui.folder);
  const onClose = () => dialog.close();

  button.addEventListener("click", onButton);
  ui.close.addEventListener("click", onClose);
  ui.cancel.addEventListener("click", onCancel);
  ui.resume.addEventListener("click", onResume);
  ui.remove.addEventListener("click", onDelete);
  ui.mix.addEventListener("change", onMix);
  ui.files.addEventListener("change", onPickFiles);
  ui.folder.addEventListener("change", onPickFolder);
  const unsubscribe = pack.subscribe(render);
  render();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe();
      button.removeEventListener("click", onButton);
      extractor?.destroy();
      extractor = null;
      dialog.remove();
    },
  };
}
