import type { AccountSnapshot } from "./types";

export type LiveConnection =
  | "disconnected"
  | "connecting"
  | "live"
  | "reconnecting"
  | "offline"
  | "session-expired";
export type AccountState = {
  data: AccountSnapshot | null;
  pending: boolean;
  error: string;
  connection: LiveConnection;
};
type Socket = Pick<
  WebSocket,
  | "readyState"
  | "send"
  | "close"
  | "onopen"
  | "onmessage"
  | "onclose"
  | "onerror"
>;
type Timer = (callback: () => void, milliseconds: number) => () => void;
const timer: Timer = (callback, milliseconds) => {
  const id = setTimeout(callback, milliseconds);
  return () => clearTimeout(id);
};
const validCursor = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 19 &&
  /^(?:0|[1-9]\d*)$/.test(value) &&
  BigInt(value) <= 9223372036854775807n;
export class AccountSessionExpired extends Error {}

export function accountSocketUrl(
  location: { protocol: string; hostname: string; origin: string },
  configured?: string,
  localPort = 3001,
) {
  const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(
    location.hostname,
  );
  const fallback =
    local && location.protocol === "http:"
      ? `ws://${location.hostname === "::1" ? "[::1]" : location.hostname}:${localPort}/ws`
      : `${location.origin.replace(/^http/, "ws")}/ws`;
  const url = new URL(configured || fallback, location.origin);
  if (
    !["ws:", "wss:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    (location.protocol === "https:" && url.protocol !== "wss:")
  )
    throw new Error("Invalid live updates URL");
  url.search = "";
  url.hash = "";
  return url;
}

/** One user-scoped store/connection, shared by every account view. */
export function createAccountClient(options: {
  userId: string | null;
  fetchSnapshot: (signal: AbortSignal) => Promise<AccountSnapshot>;
  createSocket: (cursor: string) => Socket;
  onUnauthorized: () => void;
  setTimer?: Timer;
}) {
  const schedule = options.setTimer ?? timer;
  const initial: AccountState = {
    data: null,
    pending: false,
    error: "",
    connection: options.userId ? "connecting" : "disconnected",
  };
  let state = initial;
  const listeners = new Set<() => void>();
  let running = false,
    online = true,
    lifetime = 0,
    connectionEpoch = 0;
  let socket: Socket | null = null,
    ready = false,
    caughtUp: string | null = null;
  let applied = "0",
    received = "0",
    acknowledged = "0",
    pending: string[] = [];
  let inFlight: Promise<boolean> | null = null,
    controller: AbortController | null = null,
    forceRefresh = false;
  let retries = 0,
    snapshotRetries = 0;
  let cancelReconnect: (() => void) | undefined,
    cancelRefresh: (() => void) | undefined;
  let cancelBatch: (() => void) | undefined,
    cancelFallback: (() => void) | undefined,
    cancelHandshake: (() => void) | undefined;

  function update(next: Partial<AccountState>) {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }
  function current(target: Socket) {
    return running && socket === target;
  }
  function dropSocket() {
    cancelHandshake?.();
    cancelHandshake = undefined;
    const old = socket;
    socket = null;
    ready = false;
    caughtUp = null;
    pending = [];
    if (old) {
      old.onopen = old.onclose = old.onmessage = old.onerror = null;
      try {
        old.close();
      } catch {}
    }
  }
  function syncStatus() {
    if (
      ready &&
      caughtUp !== null &&
      BigInt(applied) >= BigInt(caughtUp) &&
      !state.error
    ) {
      retries = 0;
      update({ connection: "live" });
    } else if (socket?.readyState === 1) update({ connection: "connecting" });
  }
  function acknowledge() {
    if (!socket || socket.readyState !== 1) return;
    const covered = pending.filter(
      (cursor) => BigInt(cursor) <= BigInt(applied),
    );
    const last = covered.at(-1);
    if (!last || BigInt(last) <= BigInt(acknowledged)) return;
    try {
      socket.send(JSON.stringify({ type: "ACK", cursor: last }));
      acknowledged = last;
      pending = pending.filter((cursor) => BigInt(cursor) > BigInt(last));
    } catch {
      dropSocket();
      reconnectLater();
    }
  }
  function endSession() {
    stop();
    update({
      data: null,
      pending: false,
      connection: "session-expired",
      error: "Your session has expired. Please log in.",
    });
    options.onUnauthorized();
  }
  function reconnectLater() {
    if (!running || !online || cancelReconnect) return;
    update({ connection: state.data ? "reconnecting" : "connecting" });
    const delay = Math.min(10000, 500 * 2 ** Math.min(retries++, 5));
    cancelReconnect = schedule(() => {
      cancelReconnect = undefined;
      void connect();
    }, delay);
  }
  function refreshLater() {
    if (!running || !online || cancelRefresh) return;
    const delay = Math.min(10000, 500 * 2 ** Math.min(snapshotRetries++, 5));
    cancelRefresh = schedule(() => {
      cancelRefresh = undefined;
      void refreshInternal();
    }, delay);
  }
  function refreshInternal(): Promise<boolean> {
    if (!running || !online) return Promise.resolve(false);
    if (inFlight) return inFlight;
    cancelBatch?.();
    cancelBatch = undefined;
    const generation = lifetime;
    const work = (async () => {
      do {
        forceRefresh = false;
        controller = new AbortController();
        update({ pending: true });
        try {
          const snapshot = await options.fetchSnapshot(controller.signal);
          if (!running || generation !== lifetime) return false;
          if (snapshot?.userId !== options.userId)
            throw new AccountSessionExpired();
          if (
            !snapshot ||
            !validCursor(snapshot.cursor) ||
            !Array.isArray(snapshot.orders) ||
            !Array.isArray(snapshot.balances) ||
            !Array.isArray(snapshot.fills) ||
            BigInt(snapshot.cursor) < BigInt(applied)
          )
            throw new Error("Invalid account snapshot");
          applied = snapshot.cursor;
          snapshotRetries = 0;
          cancelRefresh?.();
          cancelRefresh = undefined;
          update({ data: snapshot, error: "", pending: false });
          acknowledge();
          syncStatus();
        } catch (error) {
          if (!running || generation !== lifetime) return false;
          if (error instanceof AccountSessionExpired) {
            endSession();
            return false;
          }
          update({
            pending: false,
            error: "Unable to refresh account data. Retrying…",
            connection: socket?.readyState === 1 ? "offline" : state.connection,
          });
          if (socket?.readyState === 1) refreshLater();
          else reconnectLater();
          return false;
        }
      } while (
        running &&
        online &&
        (forceRefresh ||
          pending.some((cursor) => BigInt(cursor) > BigInt(applied)))
      );
      return true;
    })();
    inFlight = work;
    void work.finally(() => {
      if (generation === lifetime && inFlight === work) {
        inFlight = null;
        controller = null;
      }
    });
    return work;
  }
  function queueEventRefresh() {
    if (inFlight || cancelBatch) return;
    cancelBatch = schedule(() => {
      cancelBatch = undefined;
      void refreshInternal();
    }, 25);
  }
  async function connect() {
    if (!running || !online) return;
    const epoch = ++connectionEpoch;
    dropSocket();
    cancelReconnect?.();
    cancelReconnect = undefined;
    update({ connection: state.data ? "reconnecting" : "connecting" });
    // A focus/reconnect must include changes made after an older read began.
    if (inFlight) forceRefresh = true;
    if (
      !(await refreshInternal()) ||
      !running ||
      !online ||
      epoch !== connectionEpoch
    )
      return;
    try {
      const target = options.createSocket(applied);
      socket = target;
      received = acknowledged = applied;
      cancelHandshake = schedule(() => {
        if (current(target) && !ready) {
          dropSocket();
          reconnectLater();
        }
      }, 10000);
      target.onopen = () => {
        if (current(target)) syncStatus();
      };
      target.onerror = () => {
        /* onclose or the handshake deadline starts reconnect */
      };
      target.onclose = (event) => {
        if (!current(target)) return;
        dropSocket();
        if (event.code === 4401) endSession();
        else reconnectLater();
      };
      target.onmessage = (event) => {
        if (!current(target)) return;
        try {
          const frame = JSON.parse(String(event.data));
          if (
            frame.type === "READY" &&
            frame.version === 1 &&
            frame.cursor === acknowledged
          ) {
            ready = true;
            cancelHandshake?.();
            cancelHandshake = undefined;
            return;
          }
          if (!ready || !validCursor(frame.cursor)) throw new Error();
          if (
            frame.type === "CAUGHT_UP" &&
            BigInt(frame.cursor) <= BigInt(received)
          ) {
            caughtUp = frame.cursor;
            syncStatus();
            return;
          }
          if (
            frame.type !== "EVENT" ||
            frame.data?.type !== "USER_ENGINE_RESULT" ||
            frame.data?.version !== 1
          )
            throw new Error();
          if (BigInt(frame.cursor) <= BigInt(received)) return;
          received = frame.cursor;
          pending.push(frame.cursor);
          if (BigInt(frame.cursor) <= BigInt(applied)) acknowledge();
          else queueEventRefresh();
        } catch {
          dropSocket();
          reconnectLater();
        }
      };
    } catch {
      update({ connection: "offline" });
      reconnectLater();
    }
  }
  function fallback() {
    cancelFallback = schedule(() => {
      cancelFallback = undefined;
      if (!running) return;
      if (online && state.connection !== "live") void refreshInternal();
      fallback();
    }, 10000);
  }
  function stop() {
    running = false;
    lifetime++;
    connectionEpoch++;
    controller?.abort();
    controller = null;
    inFlight = null;
    cancelReconnect?.();
    cancelRefresh?.();
    cancelBatch?.();
    cancelFallback?.();
    cancelHandshake?.();
    cancelReconnect =
      cancelRefresh =
      cancelBatch =
      cancelFallback =
      cancelHandshake =
        undefined;
    dropSocket();
    forceRefresh = false;
    applied = received = acknowledged = "0";
    update(initial);
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    getServerSnapshot: () => initial,
    start() {
      if (!options.userId || running) return;
      running = true;
      lifetime++;
      online = true;
      fallback();
      void connect();
    },
    stop,
    refresh() {
      if (inFlight) forceRefresh = true;
      return refreshInternal();
    },
    resume() {
      if (!running) return;
      online = true;
      retries = 0;
      void connect();
    },
    offline() {
      online = false;
      connectionEpoch++;
      cancelReconnect?.();
      cancelReconnect = undefined;
      dropSocket();
      update({ connection: "offline" });
    },
  };
}
