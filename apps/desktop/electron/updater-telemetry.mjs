import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const markerFilename = "electron-updater-pending.v1.json";

export function updateError(code, message) {
  return Object.assign(new Error(message), { code });
}

const reasons = {
  offline: "user_action",
  dns: "unknown",
  tls: "unknown",
  http_4xx: "unknown",
  http_5xx: "provider",
  timeout: "unknown",
  connection_lost: "unknown",
  proxy: "unknown",
  signature: "openwork",
  checksum: "openwork",
  permission: "user_action",
  read_only_location: "user_action",
  disk_full: "user_action",
  missing_asset: "openwork",
  manifest_mismatch: "openwork",
  invalid_manifest: "openwork",
  native_updater_unavailable: "openwork",
  updater_unavailable: "openwork",
  cancelled: "user_action",
  policy_blocked: "user_account",
  unsupported_os: "user_action",
  invalid_target: "openwork",
  no_update_available: "unknown",
  not_staged: "unknown",
  staged_channel_conflict: "unknown",
  unknown: "unknown",
};

export function updateFailure(stage, failureReason, targetVersion, attemptId = null) {
  return { stage, failure_reason: failureReason, responsible: reasons[failureReason], targetVersion, attemptId };
}

const connectionLost = /\b(?:ERR_CONNECTION_(?:RESET|CLOSED|ABORTED|REFUSED|FAILED)|ERR_EMPTY_RESPONSE|ERR_NETWORK_IO_SUSPENDED|ERR_ADDRESS_UNREACHABLE|ERR_CONTENT_LENGTH_MISMATCH|ERR_INCOMPLETE_CHUNKED_ENCODING|ERR_HTTP2_[A-Z_]+|ERR_QUIC_[A-Z_]+|ECONNRESET|ECONNREFUSED|ECONNABORTED|EHOSTUNREACH|EPIPE)\b|socket hang up/;

function errorCode(error) {
  const net = /\bnet::(ERR_[A-Z0-9_]{1,60})\b/.exec(String(error?.message ?? ""))?.[1];
  if (net) return net;
  const code = String(error?.code ?? "");
  if (/^[A-Z][A-Z0-9_]{1,60}$/.test(code)) return code;
  const domain = String(error?.domain ?? "");
  return /^-?\d{1,10}$/.test(code) && /^[A-Za-z]{1,60}$/.test(domain) ? `${domain}:${code}` : null;
}

export function classifyUpdateError(stage, error, targetVersion, attemptId = null) {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "");
  const status = error?.statusCode;
  const reportedCode = errorCode(error);
  const make = (reason, at = stage) => ({
    ...updateFailure(at, reason, targetVersion, attemptId),
    ...(reportedCode ? { errorCode: reportedCode } : {}),
  });
  if (/^(EACCES|EPERM)$/.test(code) || /permission denied|operation not permitted/i.test(message)) return make("permission");
  if (code === "EROFS" || /read[- ]only (?:volume|file system)|app translocation/i.test(message)) return make("read_only_location");
  if (code === "ENOSPC" || /no space left on device/i.test(message)) return make("disk_full");
  if (code === "ERR_UPDATER_INVALID_SIGNATURE" || (stage === "stage" && /signature|code sign|designated requirement/i.test(message))) return make("signature", "verify");
  if (code === "ERR_CHECKSUM_MISMATCH" || /^(?:(?:sha256|sha512) )?checksum mismatch/i.test(message)) return make("checksum", "verify");
  if (code === "ERR_UPDATER_NO_CHECKSUM") return make("invalid_manifest", "verify");
  if (code === "OPENWORK_MANIFEST_MISMATCH") return make("manifest_mismatch", "verify");
  if (code === "OPENWORK_INVALID_TARGET") return make("invalid_target");
  if (code === "OPENWORK_NATIVE_UPDATER_UNAVAILABLE") return make("native_updater_unavailable");
  if (["ERR_UPDATER_INVALID_UPDATE_INFO", "ERR_UPDATER_INVALID_VERSION"].includes(code)) return make("invalid_manifest");
  if (status === 404 || status === 410 || ["ERR_UPDATER_CHANNEL_FILE_NOT_FOUND", "ERR_UPDATER_ZIP_FILE_NOT_FOUND", "ERR_UPDATER_ASSET_NOT_FOUND", "ERR_UPDATER_NO_FILES_PROVIDED"].includes(code)) return make("missing_asset");
  if (status >= 500 && status < 600) return make("http_5xx");
  if (status >= 400 && status < 500) return make("http_4xx");
  const network = `${code} ${message}`;
  if (/\b(?:ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ENETUNREACH)\b/.test(network)) return make("offline");
  if (/\b(?:ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED|ERR_DNS_[A-Z_]+)\b/.test(network)) return make("dns");
  if (/\b(?:ERR_(?:CERT|SSL|TLS)_[A-Z_]+|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN)\b/.test(network)) return make("tls");
  if (/\b(?:OPENWORK_STAGING_TIMEOUT|ETIMEDOUT|ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT)\b/.test(network) || /^(?:request timed out|timed out waiting)/i.test(message)) return make("timeout");
  if (/\bERR_(?:PROXY_[A-Z_]+|TUNNEL_CONNECTION_FAILED)\b/.test(network)) return make("proxy");
  if (connectionLost.test(network)) return make("connection_lost");
  if (error?.name === "CancellationError" || /\b(?:ABORT_ERR|ERR_ABORTED|ERR_CANCELED)\b/.test(network)) return make("cancelled");
  if (stage === "install" && /no update filepath provided/i.test(message)) return make("not_staged");
  return make("unknown");
}

// Written synchronously immediately before install, including the quit handler.
// An updater failure to record telemetry must never stop the install.
export function createPendingUpdateMarker(getDirectory, enabled) {
  const file = () => path.join(getDirectory(), markerFilename);
  return {
    write(currentVersion, targetVersion, trigger) {
      const attemptId = randomUUID();
      if (enabled && targetVersion && currentVersion !== targetVersion) {
        try {
          const marker = file();
          mkdirSync(path.dirname(marker), { recursive: true });
          writeFileSync(`${marker}.tmp`, JSON.stringify({ currentVersion, targetVersion, trigger, attemptId, writtenAt: Date.now() }), { mode: 0o600 });
          renameSync(`${marker}.tmp`, marker);
        } catch { }
      }
      return attemptId;
    },
    clear() {
      if (!enabled) return;
      try { rmSync(file(), { force: true }); } catch { }
    },
    take() {
      if (!enabled) return null;
      try {
        const raw = readFileSync(file(), "utf8");
        rmSync(file());
        const { writtenAt, ...pending } = JSON.parse(raw);
        const secondsSinceQuit = Math.round((Date.now() - writtenAt) / 1000);
        return secondsSinceQuit >= 0 ? { ...pending, secondsSinceQuit } : pending;
      } catch {
        return null;
      }
    },
  };
}
