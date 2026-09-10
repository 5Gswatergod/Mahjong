import { parentPort } from "node:worker_threads";
import { chooseBotClaimAction, chooseBotTurnAction } from "./bot-policy.js";
import type { BotTask } from "./bot-workers.js";

parentPort?.on("message", (task: BotTask) => {
  try {
    const result = task.kind === "turn"
      ? chooseBotTurnAction(task.privateState, task.context)
      : chooseBotClaimAction(task.actions, task.privateState, task.context);
    parentPort?.postMessage({ result });
  } catch { parentPort?.postMessage({ error: true }); }
});
