export type Msg =
  | { type: 'capture-full'; tabId: number }
  | { type: 'start-picker'; tabId: number }
  | { type: 'picked' }
  | { type: 'picker-cancelled' };
export type Reply = { ok: true } | { ok: false; error: string };
