export class Dialogs {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = new Set<AbortController>();
  get busy() { return this.pending.size > 0; }
  cancel() {
    for (const controller of this.pending) controller.abort();
  }
  async run<T>(signal: AbortSignal, show: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    this.pending.add(controller);
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => { release = resolve; });
    try {
      await previous;
      if (!combined.aborted) return await show(combined);
    } finally {
      this.pending.delete(controller);
      release();
    }
  }
}
