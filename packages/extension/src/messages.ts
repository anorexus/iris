export type Msg =
  | { type: 'toggle-panel' } // to the result page, which loads the panel itself
  | { type: 'panel-full' | 'panel-pick' | 'panel-last' }
  | { type: 'capture-full'; tabId: number }
  | { type: 'start-picker'; tabId: number }
  | { type: 'picked' }
  | { type: 'picker-cancelled' }
  | { type: 'open-menu' } // from the pill
  | { type: 'watch-resize'; tabId: number }
  | { type: 'resize-window'; width: number; height: number; tabId?: number }; // tabId from the popup, which is in no tab
export type Reply = { ok: true } | { ok: false; error: string };
