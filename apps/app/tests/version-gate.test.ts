import { describe, expect, test } from "bun:test";
import {
  compareOsVersions,
  isAlphaChannelAllowedByDesktopConfig,
  isAlphaUpdateAllowed,
  isOsVersionAtLeast,
  isUpdateSupportedOnOs,
  resolveAutomaticStableDesktopUpdate,
  resolveDesktopUpdateChannel,
  resolveFreshStableDesktopUpdate,
  selectStableDesktopUpdate,
} from "../src/app/lib/version-gate";

const metadata = {
  minAppVersion: "0.11.207",
  latestAppVersion: "0.17.24",
  publishedDesktopVersions: ["0.17.22", "0.17.23", "0.17.24"],
};

describe("alpha desktop update policy", () => {
  test("keeps alpha available when the policy is missing or enabled", () => {
    expect(isAlphaChannelAllowedByDesktopConfig({})).toBe(true);
    expect(isAlphaChannelAllowedByDesktopConfig({ allowAlphaUpdates: true })).toBe(true);
    expect(resolveDesktopUpdateChannel("alpha", {})).toBe("alpha");
  });

  test("forces policy-disabled alpha selections back to stable", () => {
    const desktopConfig = { allowAlphaUpdates: false };

    expect(isAlphaChannelAllowedByDesktopConfig(desktopConfig)).toBe(false);
    expect(resolveDesktopUpdateChannel("alpha", desktopConfig)).toBe("stable");
    expect(resolveDesktopUpdateChannel("stable", desktopConfig)).toBe("stable");
  });

  test("blocks every alpha build when the organization turns alpha off", () => {
    expect(isAlphaUpdateAllowed("999.0.0-alpha.1", { allowAlphaUpdates: false })).toBe(false);
  });

  test("installs the newest alpha even when it is several releases past the stable version", () => {
    expect(isAlphaUpdateAllowed("0.18.70-alpha.4466", {})).toBe(true);
    expect(isAlphaUpdateAllowed("0.18.70-alpha.4466", { allowAlphaUpdates: true })).toBe(true);
    expect(isAlphaUpdateAllowed("0.19.0-alpha.1", null)).toBe(true);
  });

  test("lets alpha run one patch past an organization's highest allowed version", () => {
    const desktopConfig = { allowAlphaUpdates: true, allowedDesktopVersions: ["0.18.35"] };

    expect(isAlphaUpdateAllowed("0.18.36-alpha.2492+4921a02", desktopConfig)).toBe(true);
    expect(isAlphaUpdateAllowed("0.18.37-alpha.2492+4921a02", desktopConfig)).toBe(false);
  });
});

describe("selectStableDesktopUpdate", () => {
  test("selects the highest approved published release above the installed version", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "0.17.22",
      metadata,
      desktopConfig: { allowedDesktopVersions: ["0.17.23"] },
    })).toEqual({
      kind: "update",
      targetVersion: "0.17.23",
      latestPublishedVersion: "0.17.24",
    });
  });

  test("reports a newer published release that still needs administrator approval", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "0.17.23",
      metadata,
      desktopConfig: { allowedDesktopVersions: ["0.17.23"] },
    })).toEqual({ kind: "blocked", latestPublishedVersion: "0.17.24" });
  });

  test("never selects an older approved release", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "0.17.23",
      metadata,
      desktopConfig: { allowedDesktopVersions: ["0.17.22"] },
    })).toEqual({ kind: "blocked", latestPublishedVersion: "0.17.24" });
  });

  test("keeps unrestricted organizations on the latest compatible published release", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "0.17.22",
      metadata,
      desktopConfig: {},
    })).toEqual({
      kind: "update",
      targetVersion: "0.17.24",
      latestPublishedVersion: "0.17.24",
    });
  });

  test("updates an installed alpha build to its published stable release", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "0.17.24-alpha.2151+5221290",
      metadata,
      desktopConfig: {},
    })).toEqual({
      kind: "update",
      targetVersion: "0.17.24",
      latestPublishedVersion: "0.17.24",
    });
  });

  test("does not downgrade an alpha build ahead of every published stable release", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "0.17.25-alpha.10+abcdef0",
      metadata,
      desktopConfig: {},
    })).toEqual({ kind: "current", latestPublishedVersion: "0.17.24" });
  });

  test("blocks an alpha build when policy has not approved the newer stable release", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "0.17.24-alpha.2151+5221290",
      metadata,
      desktopConfig: { allowedDesktopVersions: ["0.17.23"] },
    })).toEqual({ kind: "blocked", latestPublishedVersion: "0.17.24" });
  });

  test("rejects an unparseable installed version", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "not-a-version",
      metadata,
      desktopConfig: {},
    })).toBeNull();
  });

  test("does not downgrade when the installed version is newer than Den's inventory", () => {
    expect(selectStableDesktopUpdate({
      currentVersion: "0.17.25",
      metadata,
      desktopConfig: {},
    })).toEqual({ kind: "current", latestPublishedVersion: "0.17.24" });
  });

  test("uses the config returned by the manual refresh instead of a stale cached policy", async () => {
    let refreshCalls = 0;
    const selection = await resolveFreshStableDesktopUpdate({
      currentVersion: "0.17.22",
      refreshDesktopConfig: async () => {
        refreshCalls += 1;
        return { allowedDesktopVersions: ["0.17.23"] };
      },
      readMetadata: async () => metadata,
    });

    expect(refreshCalls).toBe(1);
    expect(selection).toEqual({
      kind: "update",
      targetVersion: "0.17.23",
      latestPublishedVersion: "0.17.24",
    });
  });
});

describe("resolveAutomaticStableDesktopUpdate", () => {
  test("selects an exact approved published fallback when automatic latest is blocked", async () => {
    const targetVersion = await resolveAutomaticStableDesktopUpdate({
      currentVersion: "0.12.13",
      latestVersion: "0.12.18",
      desktopConfig: { allowedDesktopVersions: ["0.12.16"] },
      readMetadata: async () => ({
        minAppVersion: "0.12.13",
        latestAppVersion: "0.12.18",
        publishedDesktopVersions: ["0.12.13", "0.12.16", "0.12.18"],
      }),
    });

    expect(targetVersion).toBe("0.12.16");
  });

  test("does not target configured versions missing from the published inventory", async () => {
    const targetVersion = await resolveAutomaticStableDesktopUpdate({
      currentVersion: "0.12.13",
      latestVersion: "0.12.18",
      desktopConfig: { allowedDesktopVersions: ["0.12.16"] },
      readMetadata: async () => ({
        minAppVersion: "0.12.13",
        latestAppVersion: "0.12.18",
        publishedDesktopVersions: ["0.12.13", "0.12.18"],
      }),
    });

    expect(targetVersion).toBeNull();
  });

  test("does not target a downgrade", async () => {
    const targetVersion = await resolveAutomaticStableDesktopUpdate({
      currentVersion: "0.12.16",
      latestVersion: "0.12.18",
      desktopConfig: { allowedDesktopVersions: ["0.12.13"] },
      readMetadata: async () => ({
        minAppVersion: "0.12.13",
        latestAppVersion: "0.12.18",
        publishedDesktopVersions: ["0.12.13", "0.12.16", "0.12.18"],
      }),
    });

    expect(targetVersion).toBeNull();
  });

  test("leaves unrestricted organizations on the normal latest check", async () => {
    let metadataReads = 0;
    const targetVersion = await resolveAutomaticStableDesktopUpdate({
      currentVersion: "0.12.13",
      latestVersion: "0.12.18",
      desktopConfig: {},
      readMetadata: async () => {
        metadataReads += 1;
        return metadata;
      },
    });

    expect(targetVersion).toBeNull();
    expect(metadataReads).toBe(0);
  });

  test("leaves an approved latest release on the normal latest check", async () => {
    let metadataReads = 0;
    const targetVersion = await resolveAutomaticStableDesktopUpdate({
      currentVersion: "0.12.13",
      latestVersion: "0.12.18",
      desktopConfig: { allowedDesktopVersions: ["0.12.18"] },
      readMetadata: async () => {
        metadataReads += 1;
        return metadata;
      },
    });

    expect(targetVersion).toBeNull();
    expect(metadataReads).toBe(0);
  });
});

describe("OS version comparison and update OS gate", () => {
  test("compares dotted numeric OS versions accurately", () => {
    expect(compareOsVersions("12.7.6", "13.0")).toBe(-1);
    expect(compareOsVersions("12.0", "13.0.0")).toBe(-1);
    expect(compareOsVersions("13.0", "13.0.0")).toBe(0);
    expect(compareOsVersions("13.6.9", "13.0")).toBe(1);
    expect(compareOsVersions("14.5", "13.0")).toBe(1);
    expect(compareOsVersions("26.5.2", "13.0")).toBe(1);
    expect(compareOsVersions("21.6.0", "22.0.0")).toBe(-1);
    expect(compareOsVersions("22.0.0", "22.0.0")).toBe(0);
    expect(compareOsVersions("not-a-version", "13.0")).toBeNull();
  });

  test("blocks macOS 12.x for a 13.0-min release, allows 13.x+, and allows missing minimums", () => {
    expect(isOsVersionAtLeast("12.7.6", "13.0")).toBe(false);
    expect(isOsVersionAtLeast("12.0", "13.0")).toBe(false);
    expect(isOsVersionAtLeast("13.0", "13.0")).toBe(true);
    expect(isOsVersionAtLeast("13.6.9", "13.0")).toBe(true);
    expect(isOsVersionAtLeast("14.2.1", "13.0")).toBe(true);
    expect(isOsVersionAtLeast("26.5.2", "13.0")).toBe(true);
    expect(isOsVersionAtLeast("12.7.6", null)).toBe(true);
    expect(isOsVersionAtLeast("12.7.6", undefined)).toBe(true);
    expect(isOsVersionAtLeast("12.7.6", "")).toBe(true);

    expect(isUpdateSupportedOnOs({
      platform: "darwin",
      osVersion: "12.7.6",
      osRelease: "21.6.0",
      minimumMacOSVersion: "13.0",
    })).toBe(false);

    expect(isUpdateSupportedOnOs({
      platform: "darwin",
      osVersion: "12.7.6",
      osRelease: "21.6.0",
      minimumSystemVersion: "22.0.0",
    })).toBe(false);

    expect(isUpdateSupportedOnOs({
      platform: "darwin",
      osVersion: "13.0",
      osRelease: "22.0.0",
      minimumMacOSVersion: "13.0",
      minimumSystemVersion: "22.0.0",
    })).toBe(true);

    expect(isUpdateSupportedOnOs({
      platform: "darwin",
      osVersion: "12.7.6",
      osRelease: "21.6.0",
    })).toBe(true);

    expect(isUpdateSupportedOnOs({
      platform: "windows",
      osVersion: "10.0.22621",
      osRelease: "10.0.22621",
      minimumMacOSVersion: "13.0",
    })).toBe(true);
  });
});
