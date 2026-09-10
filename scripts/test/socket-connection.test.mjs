import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { waitForSocketConnection } from "../socket-connection.mjs";

test("a disconnect during handshake rejects and removes only its own listeners", async () => {
  const socket = new EventEmitter();
  const observer = () => {};
  socket.on("disconnect", observer);
  const pending = waitForSocketConnection(socket);
  const rejected = assert.rejects(pending, /disconnected before/);
  socket.emit("disconnect", "transport close");
  await rejected;
  assert.deepEqual(socket.listeners("disconnect"), [observer]);
  assert.equal(socket.listenerCount("connect"), 0);
  assert.equal(socket.listenerCount("connect_error"), 0);
});

test("a silent closed transport has a finite handshake deadline", async () => {
  const socket = new EventEmitter();
  await assert.rejects(waitForSocketConnection(socket, 20), /deadline exceeded/);
  assert.equal(socket.eventNames().length, 0);
});

test("successful connection and explicit errors clear handshake listeners", async () => {
  const socket = new EventEmitter();
  const connected = waitForSocketConnection(socket);
  socket.emit("connect");
  await connected;
  assert.equal(socket.eventNames().length, 0);
  const rejected = assert.rejects(waitForSocketConnection(socket), /unavailable/);
  socket.emit("connect_error", new Error("unavailable"));
  await rejected;
  assert.equal(socket.eventNames().length, 0);
});
