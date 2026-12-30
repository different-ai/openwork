import type { SurfaceHandle, SurfaceKind } from "@openwork/cdp";

export type { SurfaceHandle, SurfaceKind } from "@openwork/cdp";

export type DesktopReleaseDistribution = "public" | "cloud" | "enterprise";

export interface DesktopRelease {
  version: string;
  distribution: DesktopReleaseDistribution;
}

export type ElectronStartupObservation =
  | { state: "cdp-responsive"; detail: string }
  | { state: "crashed" | "unresponsive"; detail: string };

export interface RetainedElectronSurface {
  handle: SurfaceHandle;
  startup: ElectronStartupObservation;
}

export interface ElectronSurfaceOptions {
  profile?: "fresh" | "shared" | "blank";
  /** Exact caller-owned profile root. Hosts preserve it on surface disposal. */
  profileDir?: string;
  bootstrap?: {
    baseUrl: string;
    apiBaseUrl?: string;
    requireSignin?: boolean;
    /** Seed an installation already activated against its private Den. */
    enterpriseActivation?: { activatedAt: string; denBaseUrl: string };
  };
  env?: Record<string, string>;
  /** Exact executable on the target host. Unlike the ambient eval override, this is scoped to one launch. */
  binaryPath?: string;
  /** Published release to install before launching. Placement resolves this to binaryPath. */
  release?: DesktopRelease;
  /** Additional arguments passed to an explicit binary. */
  launchArgs?: readonly string[];
  /** Retained launch startup observation budget. */
  startupTimeoutMs?: number;
  /** Root package script used for a source Electron launch. Setting this bypasses explicit and ambient binaries. */
  devCommand?: "dev" | "dev:electron";
  /** Skip host-side sidecar/helper preparation when the caller intentionally uses existing resources. */
  prepareSharedResources?: boolean;
  /** Never share a pooled sandbox with another surface; placement provisions this one its own. */
  ownSandbox?: boolean;
}

export interface ChromeSurfaceOptions {
  profile?: "fresh" | "shared";
  /** Exact caller-owned Chrome user-data directory on the target host. Hosts preserve it on disposal. */
  profileDir?: string;
  startUrl?: string;
  headless?: boolean;
  /**
   * Report a mouse to the page (`hover: hover`, `pointer: fine`). Headless Chrome on a Linux
   * runner finds no pointer device and reports `hover: none`, so CSS hover-only controls
   * (Tailwind v4 `hover:` and `group-hover:` are gated on `(hover: hover)`) never appear.
   */
  mouse?: boolean;
  /** Use a synthetic device in local headless Chrome. Optionally supply a test WAV. */
  fakeMicrophone?: true | string;
  /**
   * Chrome --host-resolver-rules, e.g. "MAP office.acmerobotics.internal:80 127.0.0.1:52664": the browser shows and links to a
   * real-looking address while reaching a local service. Local Chrome only.
   */
  hostRules?: string;
}

/** Blink overrides for a fine, hover-capable primary pointer (ui::HoverType HOVER = 2, ui::PointerType FINE = 4). */
export const MOUSE_POINTER_CHROME_ARG = "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";

export interface DenServiceOptions {
  orgMode?: "single_org" | "multi_org";
  seed?: "acme" | "none";
}

export interface DenServiceHandle {
  webUrl: string;
  apiUrl: string;
  orgMode: "single_org" | "multi_org";
  hostKind: string;
}

export type ShareLinks = { label: string; url: string }[];

export interface Host {
  kind: string;
  /**
   * The repo/workspace root ON THIS HOST.
   *
   * A spec that passes `process.cwd()` as a workspace path is only correct when
   * the driver and the app share a filesystem. Drive a sandbox from a laptop and
   * the app is asked to open a directory that does not exist there — observed as
   * onboarding hanging on "Power your first task" with no error. Ask the host.
   */
  workspaceRoot: string;
  previewUrl?(port: number): Promise<string>;
  spawnElectron(name: string, opts?: ElectronSurfaceOptions): Promise<SurfaceHandle>;
  /** Launch without requiring product readiness; app crashes remain inspectable through the host viewer. */
  spawnElectronRetained?(name: string, opts?: ElectronSurfaceOptions): Promise<RetainedElectronSurface>;
  spawnChrome(name: string, opts?: ChromeSurfaceOptions): Promise<SurfaceHandle>;
  startDen?(opts?: DenServiceOptions): Promise<DenServiceHandle>;
  share?(): Promise<ShareLinks>;
  disposeSurface(handle: SurfaceHandle): Promise<void>;
}

export type DisposableHost = Host & AsyncDisposable & { stop(): Promise<void> };
