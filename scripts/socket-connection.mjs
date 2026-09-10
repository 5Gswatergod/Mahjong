// Keep a bounded pending handshake alive even when the transport closes early.
export function waitForSocketConnection(socket, timeoutMs = 10_000) {
  if (socket.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const settle = (error) => {
      clearTimeout(deadline);
      socket.off("connect", connected);
      socket.off("connect_error", failed);
      socket.off("disconnect", disconnected);
      if (error) reject(error);
      else resolve();
    };
    const connected = () => settle();
    const failed = (error) => settle(error instanceof Error ? error : new Error("Socket connection failed"));
    const disconnected = () => settle(new Error("Socket disconnected before connection completed"));
    const deadline = setTimeout(() => settle(new Error("Socket connection deadline exceeded")), timeoutMs);
    socket.once("connect", connected);
    socket.once("connect_error", failed);
    socket.once("disconnect", disconnected);
  });
}
