import { type Action, batchLimit, newRow, newState, openBatch, reduce, type State } from "@/lib/batch";
import * as drafts from "@/lib/drafts";
import { ApiError } from "@/lib/errors";
import { prepare } from "@/lib/images";

const SAVE_DELAY = 300;
/** A page that is being loaded again may have to wait a moment for itself. */
const LOCK_DELAY = 500;

/** What the screen shows of a `BatchStore`. */
export type Shown = {
  /** In a locked tab: what the other tab had stored when this one opened. */
  state: State;
  /** False until the stored batch has been read. */
  ready: boolean;
  /** The batch is open in another tab: nothing may be changed here. Ends by itself when that tab is closed. */
  locked: boolean;
  /** The stored batch could not be read. Nothing is written then, because that would replace it. */
  broken: boolean;
  /** Photos that are being added now. */
  adding: { done: number; total: number } | null;
  /** What could not be added or stored, in words. */
  problems: string[];
};

export const emptyShown = (): Shown => ({
  state: newState(),
  ready: false,
  locked: false,
  broken: false,
  adding: null,
  problems: [],
});

/**
 * The batch on the screen, and the writing of it. Outside React, so that a change counts at once, and so that
 * photos are still added after the user went to another screen.
 */
export class BatchStore {
  private saved: State | null = null;
  private unreadable: unknown = null;
  private writing: Promise<void> = Promise.resolve();
  private adding: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Covers over the limit, in the message that is shown. */
  private extra = 0;
  /** Set while this tab has the lock. */
  private turn: symbol | null = null;
  /** Exists while the batch may be changed here. Aborted when it is given up or deleted: then no more photos come. */
  private run: AbortController | null = null;

  constructor(
    private readonly ownerKey: string,
    private shown: Shown,
    private readonly render: (shown: Shown) => void,
  ) {}

  private show(changes: Partial<Shown>) {
    this.shown = { ...this.shown, ...changes };
    this.render(this.shown);
  }

  private get state() {
    return this.shown.state;
  }

  // ---- One tab at a time ----

  /** Waits until no other tab has the batch, then loads it. Returns what gives it up again. */
  open = () => {
    const closed = new AbortController();
    void this.hold(closed.signal);
    return () => {
      this.leave();
      closed.abort();
    };
  };

  private async hold(closed: AbortSignal): Promise<void> {
    const slow = setTimeout(() => void this.lock(closed), LOCK_DELAY);
    const turn = Symbol();
    let held = false;
    try {
      await navigator.locks.request(this.lockName, { signal: closed }, async () => {
        clearTimeout(slow);
        this.turn = turn;
        held = true;
        await this.load(turn);
        if (!closed.aborted) await new Promise((resolve) => closed.addEventListener("abort", resolve, { once: true }));
        await this.writing.catch(() => {});
        this.end(turn);
      });
    } catch {
      this.end(turn);
      if (closed.aborted) return clearTimeout(slow); // It was still waiting.
      if (!held) return; // This browser gives no locks: shown as locked.
      // Another tab signed out and deleted everything.
      this.show({ ...emptyShown(), locked: true });
      return this.hold(closed);
    }
  }

  private get lockName() {
    return `lkks-batch:${this.ownerKey}`;
  }

  private end(turn: symbol) {
    if (this.turn !== turn) return;
    this.turn = null;
    this.run?.abort();
    this.run = null;
    clearTimeout(this.timer);
  }

  private async lock(closed: AbortSignal) {
    const state = (await drafts.readState(this.ownerKey).catch(() => null)) ?? newState();
    if (!this.turn && !closed.aborted) this.show({ ...emptyShown(), state, locked: true });
  }

  // ---- Loading and storing ----

  private async load(turn: symbol) {
    this.run?.abort();
    this.run = null;
    // Storage that cannot be read must not stop the app.
    let unreadable: unknown = null;
    const found = await drafts.loadState(this.ownerKey).catch((error) => {
      unreadable = error;
      return null;
    });
    // Nothing can be added meanwhile, here or in another tab: so no new photo is taken for a loose one.
    if (!unreadable) await drafts.deleteLoosePhotos(this.ownerKey, found).catch(() => {});
    if (this.turn !== turn) return;
    const state = found ?? newState();
    this.saved = state;
    this.unreadable = unreadable;
    this.run = new AbortController();
    this.show({ ...emptyShown(), state, ready: true, broken: !!unreadable });
  }

  /** Reads the stored batch again after `broken`. */
  tryAgain = async () => {
    if (this.turn) await this.load(this.turn);
  };

  dispatch = (action: Action): State => {
    const next = reduce(this.state, action);
    if (!this.run || next === this.state) return this.state;
    this.show({ state: next });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.stored().catch(this.report), SAVE_DELAY);
    return next;
  };

  /** Throws an ApiError with plain words in `message`. */
  stored = (): Promise<void> => {
    clearTimeout(this.timer);
    const write = async () => {
      if (!this.run) throw elsewhere();
      const { state } = this;
      if (state === this.saved) return;
      if (this.unreadable) throw notStored(this.unreadable);
      await drafts.storeState(this.ownerKey, state).catch((error) => {
        throw notStored(error);
      });
      this.saved = state;
      if (state === this.state) drafts.dropLast(this.ownerKey);
    };
    return (this.writing = this.writing.then(write, write));
  };

  /** The page may be closed at any moment after this. */
  leave = () => {
    if (!this.run || this.unreadable || this.state === this.saved) return;
    try {
      drafts.keepLast(this.ownerKey, this.state);
    } catch {
      // Full. The write below is the only chance left.
    }
    void this.stored().catch(() => {});
  };

  clear = async ({ all = false } = {}) => {
    if (all) return this.clearAll();
    const photos = this.state.current.rows.map((row) => row.coverId);
    this.dispatch({ type: "clear" });
    await this.stored();
    await drafts.deletePhotos(this.ownerKey, photos);
  };

  /** Also for a locked tab: the other one then loses the batch, and cannot write it again. */
  private async clearAll() {
    if (!this.run) {
      return navigator.locks.request(this.lockName, { steal: true }, () => drafts.deleteAll(this.ownerKey));
    }
    this.run.abort();
    this.run = new AbortController();
    clearTimeout(this.timer);
    const state = newState();
    this.show({ ...emptyShown(), state, ready: true });
    // Nothing is written first: this must work when the storage is full.
    const remove = async () => {
      await drafts.deleteAll(this.ownerKey);
      this.saved = state;
      this.unreadable = null;
    };
    return (this.writing = this.writing.then(remove, remove));
  }

  // ---- Photos ----

  getPhoto = (coverId: string) => drafts.getPhoto(this.ownerKey, coverId);

  /** Throws an ApiError with plain words in `message`. */
  putPhoto = async (coverId: string, photo: Blob) => {
    if (!this.run) throw elsewhere();
    await drafts.putPhoto(this.ownerKey, coverId, photo).catch((error) => {
      throw notStored(error);
    });
  };

  /** Adds new covers to the open batch, in order. `problems` says what was refused. */
  addPhotos = (files: Blob[]): Promise<void> => {
    const { run } = this;
    if (!run) return Promise.resolve();
    const { adding } = this.shown;
    // What an upload that is still running could not add must be seen too.
    if (!adding) this.closeProblems();
    this.show({ adding: { done: adding?.done ?? 0, total: (adding?.total ?? 0) + files.length } });
    return (this.adding = this.adding.then(() => this.addAll(files, run.signal)));
  };

  private async addAll(files: Blob[], ended: AbortSignal) {
    const problems: string[] = [];
    /** The files of each reason. */
    const refused = new Map<string, string[]>();
    for (const [n, file] of files.entries()) {
      if (ended.aborted) return;
      // Asked each time: **Scan** may have been tapped meanwhile.
      if ((openBatch(this.state)?.rows.length ?? 0) >= this.limit) this.extra++;
      else {
        try {
          const photo = await prepare(file);
          if (ended.aborted) return;
          const row = newRow();
          await this.place(row.coverId, photo, { type: "add", rows: [row] }, { type: "remove", rowId: row.id });
          if (ended.aborted) return;
          askToKeep();
        } catch (error) {
          if (ended.aborted) return;
          if (error instanceof StorageError) {
            problems.push(`${error.message} ${notAdded(files.length - n)}`);
            this.added(files.length - n);
            break;
          }
          const { message } = error as Error;
          refused.set(message, [...(refused.get(message) ?? []), file instanceof File ? file.name : ""]);
        }
      }
      this.added(1);
    }
    for (const [reason, names] of refused) {
      const known = names.filter(Boolean).join(", ");
      problems.push(known ? `${known}: ${reason}` : reason);
    }
    // One line for all uploads that ran together.
    const full = `A batch holds ${this.limit}. `;
    const before = this.shown.problems.filter((problem) => !problem.startsWith(full));
    if (this.extra) problems.push(full + notAdded(this.extra));
    if (problems.length) this.show({ problems: [...before, ...problems] });
  }

  private added(files: number) {
    const { done, total } = this.shown.adding!;
    this.show({ adding: done + files < total ? { done: done + files, total } : null });
  }

  /** Another photo for a cover of the open batch. False: nothing changed, and `problems` says why. */
  retakePhoto = async (rowId: string, file: Blob, cancelled?: AbortSignal): Promise<boolean> => {
    const old = openBatch(this.state)?.rows.find((row) => row.id === rowId);
    if (!old || !this.run) return false;
    const ended = this.run.signal;
    const coverId = crypto.randomUUID();
    this.closeProblems();
    try {
      const photo = await prepare(file);
      if (ended.aborted || cancelled?.aborted) return false;
      const change = (coverId: string): Action => ({ type: "retake", rowId, coverId });
      await this.place(coverId, photo, change(coverId), change(old.coverId));
    } catch (error) {
      if (!ended.aborted && !cancelled?.aborted) this.report(error);
      return false;
    }
    // The cover may have been removed or sent to the scan meanwhile.
    const changed = !!openBatch(this.state)?.rows.some((row) => row.coverId === coverId);
    await drafts.deletePhotos(this.ownerKey, [changed ? old.coverId : coverId]).catch(() => {});
    return changed;
  };

  /** Takes a cover out of the open batch. */
  removeCover = async (rowId: string) => {
    const old = openBatch(this.state)?.rows.find((row) => row.id === rowId);
    if (!old) return;
    this.dispatch({ type: "remove", rowId });
    try {
      await this.stored();
      await drafts.deletePhotos(this.ownerKey, [old.coverId]);
    } catch (error) {
      this.report(error);
    }
  };

  /** The photo first: a row is never stored without one. If either cannot be stored, neither is kept. */
  private async place(coverId: string, photo: Blob, change: Action, undo: Action) {
    const { run } = this;
    await this.putPhoto(coverId, photo);
    if (this.run !== run) return;
    this.dispatch(change);
    try {
      await this.stored();
    } catch (error) {
      this.dispatch(undo);
      await drafts.deletePhotos(this.ownerKey, [coverId]).catch(() => {});
      throw error;
    }
  }

  private get limit() {
    return batchLimit(this.ownerKey === "demo" ? "demo" : "owner");
  }

  private report = (error: unknown) => {
    // One reason is enough: a full storage would repeat itself with every change.
    if (!this.shown.problems.length) this.show({ problems: [(error as Error).message] });
  };

  closeProblems = () => {
    this.extra = 0;
    this.show({ problems: [] });
  };
}

const elsewhere = () => new ApiError("invalid_input", "This batch is open in another tab.");

/** With **Try again**, and with its own words instead of those of a code. */
class StorageError extends ApiError {
  constructor(message: string) {
    super("invalid_input", message, "retry");
  }
}

export function notStored(error: unknown) {
  const full = error instanceof Error && error.name === "QuotaExceededError";
  return new StorageError(
    full ? "The storage of this browser is full." : "The storage of this browser does not work right now.",
  );
}

const notAdded = (covers: number) => (covers === 1 ? "1 cover was not added." : `${covers} covers were not added.`);

let asked = false;
/** Once, with the first cover: so that the browser does not clear the drafts when it needs space. */
function askToKeep() {
  if (asked) return;
  asked = true;
  void navigator.storage?.persist?.().catch(() => {});
}
