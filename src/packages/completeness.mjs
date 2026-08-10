import {
  emptyOutputStatistics,
  emptyOutputTaskStatistics,
  mergeOutputStatistics,
  mergeOutputTaskStatistics,
} from "./output-validation.mjs";

export function emptyProjectContextStatistics() {
  return {
    projectsTotal: 0,
    projectsComplete: 0,
    projectsIncomplete: 0,
    downloaded: 0,
    missing: 0,
    failed: 0,
    blocked: 0,
  };
}

export function deriveAccountCompleteness(options) {
  const allOutputs = mergeOutputStatistics(...(options.allOutputs ?? []));
  const activeOutputs = mergeOutputStatistics(...(options.activeOutputs ?? []));
  const outputTasks = mergeOutputTaskStatistics(...(options.outputTasks ?? []));
  const projectContexts = options.projectContexts ?? emptyProjectContextStatistics();
  const originalOutputsComplete =
    allOutputs.total === allOutputs.downloaded &&
    outputTasks.ambiguousResourceReferences === 0;
  const recoveryOutputsComplete =
    allOutputs.total === allOutputs.downloaded + allOutputs.reconstructed;
  const activeOutputsComplete =
    activeOutputs.total === activeOutputs.downloaded + activeOutputs.reconstructed;
  const projectContextsComplete =
    projectContexts.projectsTotal === projectContexts.projectsComplete;
  const classificationComplete =
    options.membershipComplete !== false && !options.hasUnclassified;
  const activeComplete =
    classificationComplete && activeOutputsComplete && projectContextsComplete;
  const complete =
    classificationComplete && recoveryOutputsComplete && projectContextsComplete;
  return {
    complete,
    activeComplete,
    activeRecoveryComplete: activeComplete,
    originalOutputsComplete,
    recoveryOutputsComplete,
    outputDownloadsComplete: originalOutputsComplete,
    projectContextsComplete,
    outputs: allOutputs,
    activeOutputs,
    outputTasks,
    projectContexts,
  };
}

export {
  emptyOutputStatistics,
  emptyOutputTaskStatistics,
  mergeOutputStatistics,
  mergeOutputTaskStatistics,
};
