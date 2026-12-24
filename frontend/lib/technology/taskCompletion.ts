import { productApi } from "./productApi";

type Completion = { id: string; done: boolean };

export function watchCompletion(userId: string, receive: (change: Completion) => void) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(`planpilot:task-completion:${userId}`);
  channel.onmessage = ({ data }) => {
    if (typeof data?.id === "string" && typeof data.done === "boolean") receive(data);
  };
  return () => channel.close();
}

export async function saveCompletion(userId: string | undefined, id: string, done: boolean) {
  const task = await productApi.updateTask(id, { done });
  if (userId && typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(`planpilot:task-completion:${userId}`);
    channel.postMessage({ id, done });
    channel.close();
  }
  return task;
}
