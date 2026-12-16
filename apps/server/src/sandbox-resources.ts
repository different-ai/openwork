import { availableParallelism, totalmem } from "node:os";

export function sandboxResources() {
  const hostGb = totalmem() / 1024 ** 3;
  return {
    cpu: Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))),
    memoryGb: Math.min(8, Math.max(1, Math.floor(hostGb / 4))),
    diskGb: 8,
  };
}
