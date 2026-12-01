// Small builders for thread facts and raw events.
export const T0 = Date.parse("2026-12-01T09:00:00.000Z");
export const MIN = 60_000;

export function thread(id, overrides = {}) {
  return {
    id,
    parentId: null,
    projectId: "proj_npi",
    environmentId: `env_${id}`,
    providerId: "claude-code",
    title: id,
    status: "idle",
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    originPluginId: null,
    branch: null,
    hostId: "host_mbp",
    hasPendingInteraction: false,
    ...overrides,
  };
}

let seq = 0;
export function resetSeq() {
  seq = 0;
}
export const raw = {
  request: (at, data = {}) => ({ seq: ++seq, type: "client/turn/requested", createdAt: at, data: { initiator: "user", source: "tell", input: [{ type: "text", text: "go" }], execution: { model: "claude-opus-5-5", reasoningLevel: "xhigh" }, ...data } }),
  started: (at) => ({ seq: ++seq, type: "turn/started", createdAt: at, data: {} }),
  completed: (at, status = "completed") => ({ seq: ++seq, type: "turn/completed", createdAt: at, data: { status } }),
  question: (at, id, status, prompt = "Merge it?") => ({ seq: ++seq, type: "system/interaction/lifecycle", createdAt: at, data: { interaction: { id, status, payload: { kind: "user_question", questions: [{ prompt }] } } } }),
  limit: (at, detail = "Request rejected (429) · No Account Pooler account is currently eligible.") => ({ seq: ++seq, type: "provider/error", createdAt: at, data: { detail, errorInfo: { category: "rate-limit", httpStatusCode: 429 } } }),
  overloaded: (at) => ({ seq: ++seq, type: "provider/error", createdAt: at, data: { detail: "529", errorInfo: { category: "overloaded", httpStatusCode: 529 } } }),
};
