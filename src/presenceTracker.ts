export type PresenceEvent = "open" | "activity";
export function isPresenceInteraction(trusted: boolean, visibility: string, focused: boolean) {
  return trusted && visibility === "visible" && focused;
}
export function createPresenceTracker(send: (event: PresenceEvent) => Promise<void>, now = Date.now) {
  let disposed = false;
  let opened = false;
  const pending = new Set<PresenceEvent>();
  const next = { open: 0, activity: 0 };
  async function record(event: PresenceEvent) {
    if (disposed || (event === "open" && opened) || pending.has(event) || now() < next[event]) return;
    pending.add(event);
    try {
      await send(event);
      if (event === "open") opened = true;
      else next.activity = now() + 300_000;
    } catch {
      // Only a later real interaction/reconnect may retry; never manufacture activity.
      next[event] = now() + 30_000;
    } finally { pending.delete(event); }
  }
  return { open: () => record("open"), activity: () => record("activity"), dispose: () => { disposed = true; } };
}
