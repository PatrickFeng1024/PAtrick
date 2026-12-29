// No network, history readers, project paths or recovery writes in inventory.
// Only the existing host journal and its verified, workspace-relative files.
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  lstatSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { hash } from "./journal.mjs";
import { cognitiveFiles } from "./cognitive-files.mjs";
import { isRef, validScope, utc } from "./cognitive-markdown.mjs";
import { fingerprint } from "./cognitive-ledger.mjs";

const prefix = "cognitiveUpgrade:";
const keyFor = (scope) => prefix + hash(scope);
const originalKey = (id) => "item:" + id;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hex = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const now = (ctx) => ctx.now?.() ?? Date.now();
const issue = (code) => Object.assign(Error(code), { code });
function requireValue(ok, code) {
  if (!ok) throw issue(code);
}
const scopeOf = (x) =>
  x.global && !x.projectId
    ? "global"
    : x.projectId && !x.global
      ? "project/" + x.projectId
      : x.scope === "work" && x.workId
        ? "work/" + x.workId
        : null;
const legacySource = (id) => "legacy:" + hash(id);
const knownAgent = (a) => a === "Codex" || a === "Antigravity";
const permissionKeys = [
  "accountRef",
  "agent",
  "purpose",
  "expiry",
  "sessionId",
  "workId",
  "allowedRefs",
];

// Old account and partition limits remain upper bounds, never new consent.
// A V3.1 agent name alone is not a processor account or a target session.
export function mapLegacyPermissions(job, at = Date.now()) {
  const empty = { readRange: [], processors: [], recipients: [] };
  if (
    !job ||
    !isRef(job.id) ||
    !knownAgent(job.source) ||
    !["active", "archive"].includes(job.partition) ||
    !positive(job.cutoff) ||
    job.cutoff > at ||
    !positive(job.grantRev) ||
    job.status !== "done" ||
    !hex(job.account) ||
    job.revoked ||
    job.readRevoked ||
    (job.expiry != null && !(job.expiry > at))
  )
    return empty;
  const sourceRef = legacySource(job.id);
  const readRange = [
    {
      sourceRef,
      agent: job.source,
      accountRef: job.account,
      partition: job.partition,
      cutoff: job.cutoff,
      grantRev: job.grantRev,
    },
  ];
  const select = (values, purposes) =>
    Array.isArray(values)
      ? values
          .filter(
            (v) =>
              v &&
              v.agent === job.agent &&
              knownAgent(v.agent) &&
              hex(v.accountRef) &&
              purposes.includes(v.purpose) &&
              positive(v.expiry) &&
              v.expiry > at &&
              (!job.expiry || v.expiry <= job.expiry) &&
              v.grantRev === job.grantRev &&
              Array.isArray(v.allowedRefs) &&
              v.allowedRefs.length === 1 &&
              v.allowedRefs[0] === sourceRef &&
              (v.workId == null || isRef(v.workId)) &&
              (v.sessionId == null || isRef(v.sessionId)),
          )
          .map((v) =>
            Object.fromEntries(
              permissionKeys
                .filter((k) => v[k] != null)
                .map((k) => [k, structuredClone(v[k])]),
            ),
          )
      : [];
  return {
    readRange,
    processors: select(job.processors, ["extract", "verify"]),
    recipients:
      job.reuse === true
        ? select(job.recipients, ["share"]).filter((x) => x.sessionId)
        : [],
  };
}

// Fingerprints are binary, so never decode through the Markdown reader.
function keyDigest(dir) {
  const base = realpathSync(dir),
    folder = join(base, "twin-private"),
    path = join(folder, "fingerprint");
  const before = lstatSync(folder);
  requireValue(
    before.isDirectory() && realpathSync(folder) === folder,
    "UNSAFE_DIRECTORY",
  );
  const s = lstatSync(path);
  requireValue(
    s.isFile() && s.nlink === 1 && s.size === 32,
    "INVALID_FINGERPRINT",
  );
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW || 0) |
      (constants.O_NONBLOCK || 0),
  );
  try {
    const matches = (x) =>
      x.dev === s.dev &&
      x.ino === s.ino &&
      x.ctimeMs === s.ctimeMs &&
      x.size === s.size &&
      x.nlink === 1;
    requireValue(matches(fstatSync(fd)), "INVALID_FINGERPRINT");
    const data = readFileSync(fd),
      after = lstatSync(folder);
    requireValue(
      data.length === 32 &&
        matches(lstatSync(path)) &&
        before.dev === after.dev &&
        before.ino === after.ino,
      "INVALID_FINGERPRINT",
    );
    return hash(data);
  } finally {
    closeSync(fd);
  }
}
function pathFor(r) {
  requireValue(
    uuid.test(r.file) && ["memory", "standard"].includes(r.kind),
    "INVALID_ITEM",
  );
  return (
    "workspace/" +
    (r.kind === "memory" ? "memory" : "standards") +
    "/" +
    r.file +
    ".md"
  );
}
function edition(fs, row, v, previous) {
  requireValue(
    positive(v.version) &&
      v.version > previous &&
      positive(v.at) &&
      hex(v.digest) &&
      hex(v.hash) &&
      typeof v.ref === "string" &&
      v.ref.endsWith(".json") &&
      uuid.test(v.ref.slice(0, -5)),
    "INVALID_EDITION",
  );
  const data = fs.read("twin-private/" + v.ref);
  requireValue(data.digest === v.hash, "SNAPSHOT_DIGEST");
  const content = JSON.parse(data.text);
  requireValue(
    typeof content.text === "string" &&
      content.text.trim() &&
      hash(content.text) === v.digest,
    "BODY_DIGEST",
  );
  requireValue(
    (content.from == null
      ? !content.validFrom
      : Number.isSafeInteger(content.from)) &&
      (content.until == null
        ? !content.validUntil
        : Number.isSafeInteger(content.until)) &&
      (content.until == null ||
        content.from == null ||
        content.until > content.from),
    "AMBIGUOUS_DATE",
  );
  const scope = scopeOf(content);
  requireValue(validScope(scope) && scope === scopeOf(row), "SCOPE_HISTORY");
  const refs = [
    ...new Set([...(v.evidenceIds ?? []), ...(v.requires ?? []).flat()]),
  ];
  requireValue(refs.every(isRef), "INVALID_SOURCE");
  return { v, content, refs };
}
function inspectItem(fs, row) {
  requireValue(
    isRef(row.id) &&
      validScope(scopeOf(row)) &&
      positive(row.rev) &&
      !row.pending &&
      ["active", "candidate", "disabled"].includes(row.status) &&
      row.versions?.length,
    "UNRESOLVED_ITEM",
  );
  const path = pathFor(row),
    file = fs.read(path);
  requireValue(
    file.digest && file.digest === row.versions.at(-1).digest,
    "ORIGINAL_CHANGED",
  );
  const editions = row.versions.map((v, i) =>
    edition(fs, row, v, row.versions[i - 1]?.version ?? 0),
  );
  const last = editions.at(-1);
  requireValue(last.content.text === file.text, "ORIGINAL_CHANGED");
  requireValue(!row.conflicts?.length, "CONFLICT");
  if (row.evidenceIds?.length) {
    last.refs = [
      ...new Set([
        ...last.refs,
        ...row.evidenceIds,
        ...(row.requires ?? []).flat(),
      ]),
    ];
    requireValue(last.refs.every(isRef), "INVALID_SOURCE");
  }
  return { row, path, editions, stamp: fingerprint(row, file.digest) };
}
function inventory(ctx, fs) {
  const { db } = ctx;
  const scopes = new Map(),
    issues = [],
    known = new Set(),
    sources = new Map();
  const cutoff = db.seq;
  const jobs = new Map();
  const unfinished = db
    .all("work:")
    .filter(
      (w) =>
        !["done", "cancelled", "completed"].includes(w.status) ||
        ["pending", "unknown"].includes(w.writeback),
    )
    .map((w) => ({
      workId: w.id,
      rev: w.rev,
      status: w.status,
      writeback: w.writeback ?? null,
    }));
  for (const job of db.all("learning:")) {
    // Retain only an identity and revision. Candidates and quotes can be
    // withdrawn later and must not be kept alive by a migration closure.
    const ref = {
      id: job.id,
      rev: job.rev,
      grantRev: job.grantRev,
      status: job.status,
    };
    jobs.set(job.id, ref);
    for (const c of Array.isArray(job.candidates) ? job.candidates : []) {
      if (isRef(c?.id))
        sources.set(c.id, sources.has(c.id) ? null : { job: ref });
    }
  }
  // Compatibility work opened after this upgrade still uses the original
  // consent / scoring flow; it must never be re-imported as an old installation.
  const allItems = db.all("item:");
  for (const r of allItems)
    if (r.formatOwner === "compat32" && r.status !== "forgotten")
      known.add(pathFor(r));
  const rows = allItems.filter((r) => r.formatOwner !== "compat32");
  const records = rows.filter((r) => r.status !== "forgotten");
  const names = new Map();
  for (const r of records) {
    const name = String(r.file).toLowerCase();
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  let key = null;
  if (records.length)
    try {
      key = keyDigest(ctx.dir);
    } catch {
      issues.push({ code: "INVALID_FINGERPRINT" });
    }
  for (const row of records) {
    const scope = scopeOf(row);
    if (!validScope(scope)) {
      issues.push({ id: row.id, code: "UNRESOLVED_SCOPE" });
      continue;
    }
    if (!scopes.has(scope))
      scopes.set(scope, { scope, entries: [], ids: [], issues: [] });
    const group = scopes.get(scope);
    group.ids.push(row.id);
    try {
      const path = pathFor(row);
      requireValue(names.get(row.file.toLowerCase()) === 1, "DUPLICATE_FILE");
      known.add(path);
      requireValue(key, "INVALID_FINGERPRINT");
      const entry = inspectItem(fs, row);
      for (const version of entry.editions) {
        const { agents, shared } = version.content;
        version.content = { agents, shared };
      }
      group.entries.push(entry);
    } catch (e) {
      const problem = { id: row.id, code: e.code ?? "INVALID_ORIGINAL" };
      group.issues.push(problem);
      issues.push(problem);
    }
  }
  for (const folder of ["workspace/memory", "workspace/standards"]) {
    try {
      for (const path of fs.list(folder))
        if (!known.has(path)) {
          issues.push({ fileRef: hash(path), code: "UNREGISTERED_MARKDOWN" });
        }
    } catch {
      issues.push({ code: "UNSAFE_DIRECTORY" });
    }
  }
  for (const group of scopes.values()) {
    group.entries.sort((a, b) => a.row.id.localeCompare(b.row.id));
    const refs = new Set(
      group.entries.flatMap((e) => e.editions.flatMap((x) => x.refs)),
    );
    group.sources = [...refs].map((id) => sources.get(id)?.job).filter(Boolean);
    for (const e of group.entries) {
      const dependencies = e.editions.flatMap((x) =>
        x.refs.map((id) => sources.get(id)?.job),
      );
      e.cutoff = fingerprint(
        key,
        e.stamp,
        dependencies.map((j) => j && [j.id, j.rev, j.grantRev, j.status]),
      );
    }
    group.stamp = fingerprint(group.entries.map((e) => e.cutoff));
  }
  const publicInfo = {
    cutoff,
    items: records.length,
    forgotten: rows.length - records.length,
    versions: records.reduce((n, r) => n + (r.versions?.length ?? 0), 0),
    unfinished,
    issues,
  };
  return { publicInfo, scopes, sources, key, jobs };
}
export function inventoryLegacy(ctx) {
  return structuredClone(inventory(ctx, cognitiveFiles(ctx)).publicInfo);
}

function activeSource(ctx, source, id) {
  if (!source) return false;
  const { job } = source;
  const live = ctx.db.get("learning:" + job.id);
  const c = live?.candidates?.find((x) => x.id === id);
  return !!(
    live &&
    live.grantRev === job.grantRev &&
    positive(live.grantRev) &&
    live.status !== "revoked" &&
    c &&
    !c.invalid &&
    ctx.learningSourceActive?.(id) === true
  );
}
function itemInput(ctx, entry, edition, sources) {
  const { row } = entry,
    { v, content, refs } = edition;
  const current = edition === entry.editions.at(-1);
  const automatic = refs.length > 0;
  const owner = ["本人填写", "本人编辑"].includes(content.source) && !automatic;
  if (current && row.learned && !row.learned.manual)
    requireValue(automatic, "MISSING_PROVENANCE");
  if (automatic)
    requireValue(
      refs.every((id) => activeSource(ctx, sources.get(id), id)),
      "SOURCE_UNAVAILABLE",
    );
  const verified =
    current &&
    row.reviewed === true &&
    row.status === "active" &&
    (owner || automatic);
  const raw = content.text.replace(/\r\n/g, "\n");
  // Indent the entire original when its leading spaces have Markdown meaning.
  const body =
    raw.split("\n")[0].trim() === raw.split("\n")[0] ? raw : "原稿\n" + raw;
  const item = {
    itemId: row.id,
    version: v.version,
    scope: scopeOf(row),
    kind: row.kind,
    topic: content.topic || "待归类",
    enabled: row.status !== "disabled",
    maturity: verified ? "active" : "emerging",
    validFrom:
      content.from ??
      Math.min(v.at, content.until == null ? v.at : content.until - 1),
    validUntil: content.until ?? null,
  };
  if (item.kind === "memory") {
    Object.assign(item, {
      body,
      category: content.category === "fact" && verified ? "fact" : "preference",
      duration: content.until != null ? "short" : "long",
      purpose: "保留旧版原稿",
    });
  } else {
    Object.assign(item, {
      trigger: item.topic,
      action: body,
      reason: owner ? "本人填写" : "旧版记录，保留原始依据",
      conditions: {
        object: "unknown",
        audience: "unknown",
        workType: "unknown",
      },
      caseIds: (content.cases ?? []).filter(isRef),
    });
  }
  const jobs = refs.map((id) => sources.get(id).job);
  const contribution = automatic
    ? {
        sources: jobs.map((j) => ({
          sourceRef: legacySource(j.id),
          sourceRev: String(j.grantRev),
        })),
        evidenceRefs: refs,
        batchId: legacySource(jobs[0].id),
        batchIds: jobs.map((j) => legacySource(j.id)),
        grantRev: jobs[0].grantRev,
      }
    : {};
  return {
    item,
    migration: true,
    legacyRev: row.rev,
    recordedAt: v.at,
    relation: "legacy",
    opId: fingerprint("V3.2", row.id, v.version, v.digest),
    ...contribution,
  };
}

// Replay the same scope, question topic and cutoff locally on both editions.
// A V3.1 agent name alone cannot prove an authorized V3.2 session. Record
// those reductions separately from changes to the actual answer.
function compareEdition(entry, input, actual, at) {
  const { row } = entry,
    expected = input.item;
  const body = expected.kind === "memory" ? "body" : "action";
  requireValue(
    actual &&
      !actual.problem &&
      actual.version === expected.version &&
      actual.rev === row.rev &&
      actual.itemId === row.id &&
      actual.kind === expected.kind &&
      actual.scope === expected.scope,
    "VERSION_MISMATCH",
  );
  requireValue(
    hash(actual[body]) === hash(expected[body]) &&
      actual.topic === expected.topic,
    "BODY_MISMATCH",
  );
  requireValue(
    actual.enabled === expected.enabled &&
      actual.maturity === expected.maturity &&
      actual.validFrom === utc(expected.validFrom) &&
      actual.validUntil ===
        (expected.validUntil == null ? null : utc(expected.validUntil)),
    "ELIGIBILITY_MISMATCH",
  );
  requireValue(
    !actual.agents.length && !actual.shared.length,
    "PERMISSION_EXPANSION",
  );
  const old = entry.editions.at(-1).content;
  const before =
    row.status === "active" &&
    row.reviewed === true &&
    (old.from == null || old.from <= at) &&
    (old.until == null || old.until > at);
  const after = actual.status === "active" && !actual.future && !actual.expired;
  requireValue(!after || before, "ROUTE_EXPANSION");
  return {
    topic: actual.topic,
    scope: actual.scope,
    at,
    prior: before ? "eligible" : "owner",
    next: after ? "eligible" : "owner",
    reason:
      before && !after
        ? "UNPROVEN_EVIDENCE"
        : old.agents?.length
          ? "SESSION_GRANT_REQUIRED"
          : null,
  };
}

export function prepareCognitiveUpgrade(ctx, options = {}) {
  if (ctx.cognitiveUpgrade) return ctx.cognitiveUpgrade;
  const fs = cognitiveFiles(ctx);
  const { publicInfo, scopes, sources, key, jobs } = inventory(ctx, fs);
  const { db } = ctx;
  const states = new Map(),
    byId = new Map(),
    entries = new Map(),
    active = new Set(),
    withdrawn = new Set();
  const unresolved = new Set(
    publicInfo.issues
      .filter((x) => x.code === "UNRESOLVED_SCOPE")
      .map((x) => x.id),
  );
  const previousReady = ctx.cognitiveScopeReady;
  const previousRead = ctx.cognitiveReadBlocked;
  const previousWrite = ctx.cognitiveWriteBlocked;
  const previousBlocked = ctx.cognitiveLegacyBlocked;
  const priorVerify = ctx.verifyCognitiveContribution;
  const priorActive = ctx.cognitiveSourceActive;
  let migrating = false,
    wrapped = false,
    running;
  const record = (scope) => db.get(keyFor(scope));
  for (const [scope, group] of scopes) {
    for (const id of group.ids) byId.set(id, group);
    for (const e of group.entries) entries.set(e.row.id, e);
    states.set(scope, { state: "inventory", scope, items: group.ids.length });
  }
  // A previously migrated legacy row can disappear after a deliberate forget.
  // Never release its staged edition just because other rows in the scope pass.
  for (const old of db.all(prefix)) {
    for (const id of old.ids ?? []) if (!byId.has(id)) withdrawn.add(id);
  }
  const sourceOK = (op) =>
    op.evidenceRefs.length > 0 &&
    op.evidenceRefs.every((id) => {
      const source = sources.get(id);
      return (
        activeSource(ctx, source, id) &&
        op.sources.some(
          (s) =>
            s.sourceRef === legacySource(source.job.id) &&
            String(s.sourceRev) === String(source.job.grantRev),
        )
      );
    });
  ctx.verifyCognitiveContribution = async (op) =>
    op.legacy ? sourceOK(op) : (await priorVerify?.(op)) === true;
  ctx.cognitiveSourceActive = (op) =>
    op.legacy ? sourceOK(op) : !priorActive || priorActive(op);
  ctx.cognitiveScopeReady = (scope) =>
    active.has(scope) && (!previousReady || previousReady(scope) === true);
  const stateOf = (scope) => states.get(scope)?.state;
  const revoked = (id) =>
    withdrawn.has(id) || ctx.cognitive?.isInvalid(id) === true;
  function independentEdit(id) {
    if (!ctx.cognitive?.has(id) || revoked(id)) return false;
    const original = db.get(originalKey(id));
    try {
      const current = ctx.cognitive.detail(id);
      return current?.origin === "owner" && current.rev > original?.rev;
    } catch {
      return false;
    }
  }
  function unavailable(id) {
    const group = byId.get(id);
    if (!group) return false;
    const entry = entries.get(id);
    if (!entry) return true;
    const latest = entry.editions.at(-1);
    return latest.refs.some((ref) => !activeSource(ctx, sources.get(ref), ref));
  }
  ctx.cognitiveLegacyBlocked = (id) =>
    !!(
      previousBlocked?.(id) ||
      revoked(id) ||
      unavailable(id) ||
      unresolved.has(id)
    );
  ctx.cognitiveReadBlocked = (id, scope) =>
    !!(
      previousRead?.(id, scope) ||
      withdrawn.has(id) ||
      migrating ||
      (byId.has(id) &&
        (!active.has(scope) || (unavailable(id) && !independentEdit(id))))
    );
  ctx.cognitiveWriteBlocked = (id, scope) =>
    !!(
      previousWrite?.(id, scope) ||
      withdrawn.has(id) ||
      migrating ||
      ["inventory", "preparing", "readOnly"].includes(stateOf(scope))
    );
  const originalSave = ctx.save.bind(ctx);
  ctx.save = (name, value, ...args) => {
    if (name.startsWith("item:")) {
      const id = name.slice(5),
        group = byId.get(id);
      if (
        migrating ||
        (group &&
          (["inventory", "preparing", "active", "readOnly"].includes(
            stateOf(group.scope),
          ) ||
            revoked(id)))
      )
        throw issue("LEGACY_READ_ONLY");
    }
    return originalSave(name, value, ...args);
  };
  function status() {
    return {
      cutoff: publicInfo.cutoff,
      items: publicInfo.items,
      versions: publicInfo.versions,
      unfinished: publicInfo.unfinished.length,
      issues: publicInfo.issues.map((x) => x.code),
      scopes: [...states.values()].map(
        ({ scope, state, items, reason, restricted }) => ({
          scope,
          state,
          items,
          reason,
          restricted,
        }),
      ),
    };
  }
  async function persist(group, state, extras = {}) {
    const { scope } = group;
    const prior = record(scope);
    const value = {
      scope,
      state,
      stamp: group.stamp,
      cutoff: publicInfo.cutoff,
      ids: group.ids,
      items: group.ids.length,
      at: now(ctx),
      ...extras,
    };
    const saved = await ctx.save(
      keyFor(scope),
      value,
      prior?.rev ?? 0,
      randomUUID(),
      "cognitive.upgrade." + state,
    );
    states.set(scope, saved);
    return saved;
  }
  function verifyCutoff(group) {
    requireValue(!db.error && !group.issues.length, "INVALID_INVENTORY");
    requireValue(key === keyDigest(ctx.dir), "FINGERPRINT_CHANGED");
    const ids = db
      .all("item:")
      .filter(
        (r) =>
          r.formatOwner !== "compat32" &&
          r.status !== "forgotten" &&
          scopeOf(r) === group.scope,
      )
      .map((r) => r.id)
      .sort();
    requireValue(
      fingerprint(ids) === fingerprint([...group.ids].sort()),
      "ITEM_SET_CHANGED",
    );
    for (const entry of group.entries) {
      const row = db.get(originalKey(entry.row.id));
      requireValue(
        row &&
          row.rev === entry.row.rev &&
          inspectItem(fs, row).stamp === entry.stamp,
        "CUTOFF_CHANGED",
      );
    }
    for (const j of group.sources) {
      const current = db.get("learning:" + j.id);
      requireValue(
        current?.rev === j.rev &&
          current.grantRev === j.grantRev &&
          current.status !== "revoked",
        "GRANT_CHANGED",
      );
    }
  }
  function safeFallback(group) {
    try {
      verifyCutoff(group);
      if (
        db.all("cognitive:invalid:").length ||
        db.all("cognitive:grant:").some((g) => g.revoked)
      )
        return false;
      for (const entry of group.entries) {
        const { row } = entry;
        if (revoked(row.id) || unavailable(row.id)) return false;
        const old = entry.editions.at(-1).content;
        if (old.agents?.length || old.shared?.length || row.learned)
          return false;
        if (ctx.cognitive.has(row.id)) {
          const x = ctx.cognitive.detail(row.id);
          if (
            !x ||
            x.problem ||
            x.rev !== row.rev ||
            x.version !== row.versions.at(-1).version
          )
            return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }
  async function fallback(group, reason, mode = "failed") {
    active.delete(group.scope);
    const state = safeFallback(group) ? mode : "readOnly";
    try {
      return await persist(group, state, { reason });
    } catch {
      const row = {
        scope: group.scope,
        state: "readOnly",
        reason: "JOURNAL_UNAVAILABLE",
        items: group.ids.length,
      };
      states.set(group.scope, row);
      return row;
    }
  }
  function protectLegacy() {
    if (wrapped) return;
    wrapped = true;
    const blocked = (q) =>
      migrating ||
      [
        "global",
        q?.projectId && "project/" + q.projectId,
        q?.workId && "work/" + q.workId,
      ].some(
        (s) => s && ["inventory", "preparing", "readOnly"].includes(stateOf(s)),
      );
    // A read-only fallback still permits owner inspection. Never pass old
    // auto-answer or background permissions through that inspection path.
    for (const name of ["rulesFor", "recall", "judge"]) {
      const original = ctx[name];
      if (original)
        ctx[name] = (q) =>
          blocked(q)
            ? name === "judge"
              ? {
                  mode: "ask",
                  auto: false,
                  refs: [],
                  reason: "升级期间已暂停自动判断",
                }
              : []
            : original(q);
    }
    const item = ctx.api.item;
    ctx.api.item = async (data) => {
      const group = byId.get(data?.id);
      if (group) {
        requireValue(!migrating, "UPGRADE_BUSY");
        if (stateOf(group.scope) === "readOnly")
          requireValue(
            ["read", "version"].includes(data.action),
            "LEGACY_READ_ONLY",
          );
        requireValue(
          !revoked(data.id) &&
            (!unavailable(data.id) || independentEdit(data.id)),
          "ITEM_UNAVAILABLE",
        );
      }
      return item(data);
    };
    const revoke = ctx.revokeOffer;
    if (revoke)
      ctx.revokeOffer = async (id, evidenceId) => {
        const group = byId.get(id);
        if (!group || !ctx.cognitive.has(id)) return revoke(id, evidenceId);
        const job = sources.get(evidenceId)?.job;
        if (job)
          await ctx.cognitive.invalidateSource(
            legacySource(job.id),
            null,
            "legacy_revoked",
          );
        else if (unavailable(id)) {
          const row = ctx.cognitive.detail(id);
          if (row && !independentEdit(id))
            await ctx.cognitive.forget(id, row.rev);
        }
      };
  }
  async function stage(group, prior) {
    const s = ctx.cognitive;
    verifyCutoff(group);
    // New V3.1 IDs may have been created in a scope already migrated. Carry
    // forward the old cutoff receipts, never overwrite V3.2 owner edits.
    const completed = prior?.comparisons ?? [];
    const receipts = new Map(completed.map((x) => [x.id, x]));
    for (const prev of completed)
      requireValue(
        entries.get(prev.id)?.cutoff === prev.cutoff && s.has(prev.id),
        "CUTOFF_CHANGED",
      );
    const marker = await persist(group, "preparing", {
      comparisons: completed,
    });
    let count = 0,
      restricted = 0;
    const comparisons = [];
    for (const record of group.entries) {
      const completedRow = receipts.get(record.row.id);
      if (completedRow) {
        comparisons.push(completedRow);
        count += record.editions.length;
        if (completedRow.reason) restricted++;
        continue;
      }
      const entry = inspectItem(fs, record.row);
      requireValue(entry.stamp === record.stamp, "CUTOFF_CHANGED");
      let previous = 0,
        expected;
      for (const edition of entry.editions) {
        const input = itemInput(ctx, entry, edition, sources);
        expected = input;
        const existing = db.get("cognitive:op:" + hash(input.opId));
        if (!existing && previous === 0)
          requireValue(!s.has(entry.row.id), "ID_COLLISION");
        if (existing)
          requireValue(
            existing.legacy === true &&
              existing.itemId === entry.row.id &&
              existing.scope === group.scope,
            "ID_COLLISION",
          );
        const result = await s.commit(
          { ...input, baseVersion: previous },
          (op) => {
            requireValue(
              db.get(originalKey(op.itemId))?.rev === entry.row.rev &&
                !revoked(op.itemId),
              "CUTOFF_CHANGED",
            );
            return !op.automatic || sourceOK(op);
          },
        );
        requireValue(
          result.version === edition.v.version && result.rev === entry.row.rev,
          "VERSION_MISMATCH",
        );
        const op = db.get("cognitive:op:" + hash(input.opId));
        requireValue(
          op?.legacy &&
            op.state === "confirmed" &&
            fs.read(op.snapshot).digest === op.snapshotDigest,
          "SNAPSHOT_DIGEST",
        );
        previous = result.version;
        count++;
      }
      const actual = s.detail(entry.row.id);
      const comparison = compareEdition(entry, expected, actual, now(ctx));
      if (options.compareRoute)
        requireValue(
          (await options.compareRoute({
            question: comparison,
            legacy: structuredClone(entry.editions.at(-1).content),
            candidate: actual,
          })) === true,
          "ROUTE_MISMATCH",
        );
      if (comparison.reason) restricted++;
      comparisons.push({
        id: entry.row.id,
        opId: actual.opId,
        digest: actual.digest,
        reason: comparison.reason,
        cutoff: record.cutoff,
      });
    }
    requireValue(
      count === group.entries.reduce((n, e) => n + e.editions.length, 0) &&
        comparisons.length === group.ids.length,
      "COUNT_MISMATCH",
    );
    await options.checkpoint?.("staged", group.scope);
    verifyCutoff(group);
    requireValue(record(group.scope)?.rev === marker.rev, "CUTOFF_CHANGED");
    for (const row of comparisons) {
      if (receipts.has(row.id)) continue;
      const x = s.detail(row.id);
      requireValue(
        x && !x.problem && x.digest === row.digest && x.opId === row.opId,
        "STAGED_CHANGED",
      );
    }
    const rights = group.sources.map((j) =>
      mapLegacyPermissions(db.get("learning:" + j.id), now(ctx)),
    );
    requireValue(
      !db
        .all("cognitive:grant:")
        .some(
          (g) =>
            !g.revoked &&
            g.allowedRefs?.some(
              (ref) =>
                group.ids.includes(ref.itemId) &&
                !completed.some((row) => row.id === ref.itemId),
            ),
        ),
      "RECIPIENT_COLLISION",
    );
    await persist(group, "active", {
      versions: count,
      restricted,
      comparisons,
      rightsDigest: fingerprint(rights),
    });
    verifyCutoff(group);
    active.add(group.scope);
  }
  async function runAll({ retry = false } = {}) {
    requireValue(ctx.cognitive && ctx.api?.item, "INSTALL_TWIN_FIRST");
    await ctx.cognitive.ready;
    protectLegacy();
    migrating = true;
    try {
      if ([...scopes.values()].some((g) => g.sources.length))
        await ctx.cognitive.revalidate(ctx.verifyCognitiveContribution);
      for (const group of scopes.values()) {
        const prior = record(group.scope);
        if (
          prior &&
          ["rollback", "readOnly", "failed"].includes(prior.state) &&
          !retry
        ) {
          states.set(group.scope, prior);
          continue;
        }
        try {
          verifyCutoff(group);
          if (prior?.stamp !== group.stamp && prior) {
            requireValue(
              prior.state === "active" &&
                prior.ids.length < group.ids.length &&
                prior.comparisons?.length === prior.ids.length,
              "CUTOFF_CHANGED",
            );
          }
          if (prior?.state === "active" && prior.stamp === group.stamp) {
            // The original cutover is immutable. Never replay V3.1 over a later
            // user edit, deletion, expired grant or withdrawal.
            requireValue(
              group.ids.every((id) => ctx.cognitive.has(id)),
              "MISSING_TARGET",
            );
            states.set(group.scope, prior);
            active.add(group.scope);
            continue;
          }
          await stage(group, prior);
        } catch (error) {
          const reason = /^[A-Z_]+$/.test(error.code ?? "")
            ? error.code
            : "VERIFY_FAILED";
          await fallback(group, reason);
        }
      }
      return status();
    } finally {
      migrating = false;
      ctx.changed?.();
    }
  }
  const service = {
    status,
    run: (options) =>
      (running ??= runAll(options).finally(() => {
        running = undefined;
      })),
    async rollback(scope) {
      requireValue(
        !running && validScope(scope) && scopes.has(scope),
        "INVALID_ROLLBACK",
      );
      const group = scopes.get(scope);
      active.delete(scope);
      const result = await fallback(group, "OWNER_ROLLBACK", "rollback");
      return { scope, state: result.state, reason: result.reason };
    },
    permissions(jobId) {
      const j = db.get("learning:" + jobId);
      const original = jobs.get(jobId);
      return mapLegacyPermissions(
        original && original.rev === j?.rev ? j : null,
        now(ctx),
      );
    },
  };
  ctx.cognitiveUpgrade = service;
  return service;
}
