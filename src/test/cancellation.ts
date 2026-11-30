/** Minimal cancellation source for tests that isolate the VS Code UI. */
export class TestCancellationTokenSource {
  private listeners = new Set<() => void>();
  readonly token = {
    isCancellationRequested: false,
    onCancellationRequested: (listener: () => void) => {
      this.listeners.add(listener);
      return { dispose: () => { this.listeners.delete(listener); } };
    }
  };
  cancel() {
    if (this.token.isCancellationRequested) { return; }
    this.token.isCancellationRequested = true;
    for (const listener of this.listeners) { listener(); }
  }
  dispose() { this.listeners.clear(); }
}
