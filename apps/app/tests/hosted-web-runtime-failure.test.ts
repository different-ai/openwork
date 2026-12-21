import { expect, test } from "bun:test";
import { createHostedWebRuntimeSource, type HostedWebMember } from "../src/react-app/shell/hosted-web-runtime-source";

function fixture(initial: HostedWebMember) {
  const state: { member: HostedWebMember; changed: () => void } = { member: initial, changed: () => undefined };
  const source = createHostedWebRuntimeSource({
    member: () => state.member,
    watch: (changed) => {
      state.changed = changed;
      return () => { state.changed = () => undefined; };
    },
  });
  return { source, state };
}

test("a late Cloud enablement cannot change the decision for a different active organization", async () => {
  const oldFlag = Promise.withResolvers<boolean>();
  const newFlag = Promise.withResolvers<boolean>();
  const { source, state } = fixture({ state: "verified", key: "one/member", cloudChats: () => oldFlag.promise });
  const stop = source.subscribe(() => undefined);
  try {
    state.member = { state: "verified", key: "two/member", cloudChats: () => newFlag.promise };
    state.changed();
    newFlag.resolve(false);
    await newFlag.promise;
    expect(source.read()).toBe("workspace");

    oldFlag.resolve(true);
    await oldFlag.promise;
    expect(source.read()).toBe("workspace");
  } finally {
    stop();
  }
});

test("a late failed flag lookup cannot move another active organization to a VM", async () => {
  const oldFlag = Promise.withResolvers<boolean>();
  const newFlag = Promise.withResolvers<boolean>();
  const { source, state } = fixture({ state: "verified", key: "one/member", cloudChats: () => oldFlag.promise });
  const stop = source.subscribe(() => undefined);
  try {
    state.member = { state: "verified", key: "two/member", cloudChats: () => newFlag.promise };
    state.changed();
    newFlag.resolve(true);
    await newFlag.promise;
    expect(source.read()).toBe("cloud");

    oldFlag.reject(new Error("Flag lookup failed"));
    await oldFlag.promise.catch(() => undefined);
    expect(source.read()).toBe("cloud");
  } finally {
    stop();
  }
});
