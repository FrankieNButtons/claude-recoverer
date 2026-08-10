import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const AVAILABLE_STATUSES = new Set(["downloaded", "reconstructed"]);
const INCOMPLETE_STATUSES = new Set([
  "blocked",
  "missing",
  "failed",
  "unavailable",
]);
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const FETCH_KEY_PATTERN = /^sha256:[0-9a-f]{64}$/i;
const IDENTITY_STATUSES = new Set([
  "identity-exact",
  "identity-ambiguous",
]);
const PATH_SHARING_STATUSES = new Set([
  "single-resource",
  "shared-path",
]);

export function emptyOutputStatistics() {
  return {
    total: 0,
    downloaded: 0,
    reconstructed: 0,
    blocked: 0,
    missing: 0,
    failed: 0,
    unavailable: 0,
  };
}

export function mergeOutputStatistics(...values) {
  const merged = emptyOutputStatistics();
  for (const value of values) {
    for (const key of [
      "total",
      "downloaded",
      "reconstructed",
      "blocked",
      "missing",
      "failed",
    ]) {
      merged[key] += value?.[key] ?? 0;
    }
  }
  merged.unavailable = merged.blocked + merged.missing + merged.failed;
  return merged;
}

export function emptyOutputTaskStatistics() {
  return {
    resourceReferences: 0,
    downloadTasks: 0,
    downloadedTasks: 0,
    sharedPathGroups: 0,
    ambiguousResourceReferences: 0,
    legacyResourceReferences: 0,
  };
}

export function mergeOutputTaskStatistics(...values) {
  const merged = emptyOutputTaskStatistics();
  for (const value of values) {
    for (const key of Object.keys(merged)) {
      merged[key] += value?.[key] ?? 0;
    }
  }
  return merged;
}

export function outputFetchKey(conversationUuid, remotePath) {
  const identity = `${conversationUuid}\0${remotePath}`;
  return `sha256:${createHash("sha256").update(identity).digest("hex")}`;
}

function incompleteTerminalStatus(asset) {
  if (asset.status === "blocked") return "blocked";
  if (asset.status === "missing") return "missing";
  const evidence = [
    asset.httpStatus,
    asset.errorCode,
    asset.causeCode,
    asset.error,
  ].filter((item) => item !== null && item !== undefined).join(" ");
  if (/\b(?:404|410)\b/.test(evidence)) return "missing";
  if (
    /\b(?:401|403)\b/.test(evidence) ||
    /(?:AUTH|AUTHORIZATION|PERMISSION|BLOCKED|OFFLINE)/i.test(evidence)
  ) {
    return "blocked";
  }
  return "failed";
}

export function outputTerminalStatus(asset) {
  if (!asset || typeof asset !== "object" || Array.isArray(asset)) return null;
  if (AVAILABLE_STATUSES.has(asset.status)) return asset.status;
  if (INCOMPLETE_STATUSES.has(asset.status)) {
    return incompleteTerminalStatus(asset);
  }
  return null;
}

function containedPath(root, candidate) {
  const difference = relative(root, candidate);
  return (
    difference === "" ||
    (difference !== ".." &&
      !difference.startsWith(`..${sep}`) &&
      !isAbsolute(difference))
  );
}

export async function validatePackageReference(options) {
  const errors = [];
  const label = options.label ?? "Package reference";
  const relativePath = options.relativePath;
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    relativePath.includes("\0") ||
    isAbsolute(relativePath)
  ) {
    return { ok: false, errors: [`${label}: invalid relativePath`] };
  }
  const root = resolve(options.root);
  const target = resolve(root, relativePath);
  if (!containedPath(root, target)) {
    return { ok: false, errors: [`${label}: relativePath escapes package`] };
  }
  let details;
  try {
    details = await lstat(target);
  } catch {
    return { ok: false, errors: [`${label}: referenced file is missing`] };
  }
  if (details.isSymbolicLink() || !details.isFile()) {
    return { ok: false, errors: [`${label}: reference is not a regular file`] };
  }
  try {
    const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)]);
    if (!containedPath(realRoot, realTarget)) {
      return { ok: false, errors: [`${label}: resolved path escapes package`] };
    }
  } catch {
    return { ok: false, errors: [`${label}: referenced file is unavailable`] };
  }
  const bytes = await readFile(target);
  if (
    options.expectedBytes !== null &&
    options.expectedBytes !== undefined &&
    (!Number.isSafeInteger(options.expectedBytes) ||
      options.expectedBytes < 0 ||
      bytes.length !== options.expectedBytes)
  ) {
    errors.push(`${label}: byte count mismatch`);
  }
  if (options.requireHash || options.expectedSha256 !== undefined) {
    if (
      typeof options.expectedSha256 !== "string" ||
      !SHA256_PATTERN.test(options.expectedSha256)
    ) {
      errors.push(`${label}: invalid SHA-256`);
    } else {
      const actual = createHash("sha256").update(bytes).digest("hex");
      if (actual !== options.expectedSha256.toLowerCase()) {
        errors.push(`${label}: SHA-256 mismatch`);
      }
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    bytes: bytes.length,
    path: target,
  };
}

export async function validateOutputAssets(options) {
  const errors = [];
  const incomplete = [];
  const outputs = emptyOutputStatistics();
  const outputTasks = emptyOutputTaskStatistics();
  const provenanceGroups = new Map();
  let checkedOutputs = 0;
  const conversations = Array.isArray(options.conversations)
    ? options.conversations
    : [];
  for (const conversation of conversations) {
    const conversationOutputs = conversation?.outputs;
    if (!Array.isArray(conversationOutputs)) {
      errors.push("Conversation outputs must be an array");
      continue;
    }
    for (const output of conversationOutputs) {
      outputs.total += 1;
      outputTasks.resourceReferences += 1;
      const asset = output?.asset;
      const terminal = outputTerminalStatus(asset);
      const label = [
        options.scopeLabel,
        conversation.sourceConversationUuid,
        output?.fileName ?? output?.uuid ?? "output",
      ].filter(Boolean).join(" / ");
      if (!terminal) {
        outputs.failed += 1;
        errors.push(`${label}: unsupported or malformed asset status`);
        continue;
      }
      const provenance = asset.provenance;
      if (provenance === undefined) {
        outputTasks.legacyResourceReferences += 1;
      } else {
        const provenanceErrors = [];
        if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)) {
          provenanceErrors.push("provenance must be an object");
        } else {
          if (provenance.schemaVersion !== 1) {
            provenanceErrors.push("unsupported provenance schema");
          }
          if (
            typeof provenance.fetchKey !== "string" ||
            !FETCH_KEY_PATTERN.test(provenance.fetchKey)
          ) {
            provenanceErrors.push("invalid provenance fetchKey");
          } else if (
            typeof conversation?.sourceConversationUuid === "string" &&
            typeof provenance.remotePath === "string" &&
            provenance.fetchKey !== outputFetchKey(
              conversation.sourceConversationUuid,
              provenance.remotePath,
            )
          ) {
            provenanceErrors.push("provenance fetchKey mismatch");
          }
          if (
            typeof provenance.remotePath !== "string" ||
            provenance.remotePath.length === 0 ||
            provenance.remotePath !== output?.remotePath
          ) {
            provenanceErrors.push("provenance remotePath mismatch");
          }
          if (
            !Array.isArray(provenance.resourceUuids) ||
            provenance.resourceUuids.length === 0 ||
            provenance.resourceUuids.some(
              (uuid) => typeof uuid !== "string" || uuid.length === 0,
            ) ||
            new Set(provenance.resourceUuids).size !== provenance.resourceUuids.length ||
            !provenance.resourceUuids.includes(output?.uuid)
          ) {
            provenanceErrors.push("invalid provenance resource UUIDs");
          }
          if (!IDENTITY_STATUSES.has(provenance.identity)) {
            provenanceErrors.push("invalid provenance identity");
          }
          if (!PATH_SHARING_STATUSES.has(provenance.pathSharing)) {
            provenanceErrors.push("invalid provenance path sharing");
          }
          if (typeof provenance.fetchAttempted !== "boolean") {
            provenanceErrors.push("invalid provenance fetchAttempted flag");
          }
          const resourceCount = Array.isArray(provenance.resourceUuids)
            ? provenance.resourceUuids.length
            : 0;
          if (
            resourceCount === 1 &&
            (provenance.identity !== "identity-exact" ||
              provenance.pathSharing !== "single-resource")
          ) {
            provenanceErrors.push("single-resource provenance is inconsistent");
          }
          if (
            resourceCount > 1 &&
            (provenance.identity !== "identity-ambiguous" ||
              provenance.pathSharing !== "shared-path")
          ) {
            provenanceErrors.push("shared-path provenance is inconsistent");
          }
        }
        errors.push(...provenanceErrors.map((error) => `${label}: ${error}`));
        if (provenanceErrors.length === 0) {
          if (provenance.identity === "identity-ambiguous") {
            outputTasks.ambiguousResourceReferences += 1;
          }
          const group = provenanceGroups.get(provenance.fetchKey) ?? {
            fetchKey: provenance.fetchKey,
            remotePath: provenance.remotePath,
            resourceUuids: provenance.resourceUuids,
            pathSharing: provenance.pathSharing,
            identity: provenance.identity,
            fetchAttempted: provenance.fetchAttempted,
            outputUuids: [],
            terminals: [],
            relativePath: asset.relativePath ?? null,
            bytes: asset.bytes ?? null,
            sha256: asset.sha256 ?? null,
          };
          group.outputUuids.push(output.uuid);
          group.terminals.push(terminal);
          provenanceGroups.set(provenance.fetchKey, group);
          if (
            group.remotePath !== provenance.remotePath ||
            JSON.stringify(group.resourceUuids) !==
              JSON.stringify(provenance.resourceUuids) ||
            group.pathSharing !== provenance.pathSharing ||
            group.identity !== provenance.identity ||
            group.fetchAttempted !== provenance.fetchAttempted ||
            group.relativePath !== (asset.relativePath ?? null) ||
            group.bytes !== (asset.bytes ?? null) ||
            group.sha256 !== (asset.sha256 ?? null)
          ) {
            errors.push(`${label}: inconsistent shared provenance group`);
          }
        }
      }
      outputs[terminal] += 1;
      const available = AVAILABLE_STATUSES.has(asset.status);
      if (!available) incomplete.push(label);
      if (available && !asset.relativePath) {
        errors.push(`${label}: ${asset.status} asset has no relativePath`);
        continue;
      }
      if (asset.relativePath !== null && asset.relativePath !== undefined) {
        const reference = await validatePackageReference({
          root: options.bundleRoot,
          relativePath: asset.relativePath,
          expectedBytes: asset.bytes,
          expectedSha256: asset.sha256,
          requireHash: true,
          label,
        });
        errors.push(...reference.errors);
        if (available && reference.ok) checkedOutputs += 1;
      }
    }
  }
  for (const group of provenanceGroups.values()) {
    const expected = [...group.resourceUuids].sort();
    const actual = [...group.outputUuids].sort();
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
      errors.push(`${group.fetchKey}: provenance resource group is incomplete`);
    }
    if (group.pathSharing === "shared-path") {
      outputTasks.sharedPathGroups += 1;
    }
    if (group.fetchAttempted) {
      outputTasks.downloadTasks += 1;
      if (group.terminals.every((terminal) => terminal === "downloaded")) {
        outputTasks.downloadedTasks += 1;
      }
    }
  }
  outputs.unavailable = outputs.blocked + outputs.missing + outputs.failed;
  const originalOutputsComplete =
    errors.length === 0 &&
    outputs.total === outputs.downloaded &&
    outputTasks.ambiguousResourceReferences === 0;
  const recoveryOutputsComplete =
    errors.length === 0 &&
    outputs.total === outputs.downloaded + outputs.reconstructed;
  return {
    ok: errors.length === 0,
    complete: recoveryOutputsComplete,
    originalOutputsComplete,
    recoveryOutputsComplete,
    outputDownloadsComplete: originalOutputsComplete,
    checkedOutputs,
    outputs,
    outputTasks,
    errors,
    incomplete,
  };
}
