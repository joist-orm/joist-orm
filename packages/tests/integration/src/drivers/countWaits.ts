import type { Socket } from "node:net";

/**
 * Runs `fn`, and returns how many times we waited for Postgres to reply before we sent more, or returned.
 *
 * This watches the `socket`, because a driver can accept a query without sending it. I.e. `pg` without `pipeline: true`
 * holds each query until the previous one has finished.
 */
export async function countWaits(socket: Socket, fn: () => Promise<unknown>): Promise<number> {
  let waits = 0;
  let replied = true;
  const write = socket.write.bind(socket) as (...args: unknown[]) => boolean;
  const spy = jest.spyOn(socket, "write").mockImplementation((...args: unknown[]) => {
    // Only count the first write after a reply, because we send the others without waiting
    if (replied) waits++;
    replied = false;
    return write(...args);
  });
  function onData(): void {
    replied = true;
  }
  // Run before the driver's own listener, because it may send the next query as soon as it reads a reply
  socket.prependListener("data", onData);
  try {
    await fn();
  } finally {
    spy.mockRestore();
    socket.off("data", onData);
  }
  return waits;
}
