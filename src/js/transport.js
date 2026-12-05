// Message channel between the GM and player windows.
// Electron: relayed through the main process. Plain browser: BroadcastChannel.

export function createTransport(role) {
  const listeners = new Set();
  const emit = (msg) => listeners.forEach((fn) => fn(msg));
  let send;

  if (window.tabletop) {
    window.tabletop.onMessage(emit);
    send = (msg) => window.tabletop.send(msg);
  } else {
    const ch = new BroadcastChannel('tabletop-map');
    const other = role === 'gm' ? 'player' : 'gm';
    ch.onmessage = (e) => {
      if (e.data?.to === role) emit(e.data.msg);
    };
    send = (msg) => ch.postMessage({ to: other, msg });
  }

  return { send, on: (fn) => listeners.add(fn), electron: !!window.tabletop };
}
