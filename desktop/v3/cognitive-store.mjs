// Host-only V3.2 store. The journal owns eligibility and relationships. The
// topic file owns the text. Snapshots are removable and never authorize use.
import { randomUUID } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { hash } from "./journal.mjs";
import {
  parseMarkdown,
  renderItem,
  replaceSection,
  isRef,
  validScope,
  utc,
} from "./cognitive-markdown.mjs";
import {
  cognitiveFiles,
  scopeDirectory,
  topicPath,
} from "./cognitive-files.mjs";
import {
  ledger,
  fingerprint,
  check,
  opaque,
  dependencies,
} from "./cognitive-ledger.mjs";
import {
  createIndex,
  compileFacts,
  policyCandidates,
  resolvePolicy,
  relevantTime,
  scopeSet,
  scoped,
} from "./cognitive-index.mjs";

const conflict = "VERSION_CONFLICT · 条目、授权或原稿已变化，请重新核对";
const normalizeTime = (t) => Date.parse(utc(t));
const parseOne = (text, kind) => {
  const { items, errors } = parseMarkdown(text, kind);
  check(
    !errors.length && items.length === 1,
    "INVALID_MARKDOWN · 请核对条目字段",
  );
  return items[0];
};
const sectionText = (file, s) => file.text.slice(s.start, s.end);
const semantic = (x) => fingerprint(x);
const makeRow = (x, op) => ({
  ...x,
  id: x.itemId,
  rev: op.editorRev ?? op.version,
  opId: op.opId,
  recordedAt: op.recordedAt,
  seq: op.seq,
  digest: op.digest,
  origin: op.automatic ? "automatic" : "owner",
  grantRev: op.grantRev,
  evidenceRefs: op.evidenceRefs,
  counterRefs: op.counterRefs,
  conflict: op.conflict,
  sourceRefs: op.sources,
  batchId: op.batchId,
});
const sectionFor = (file, id) =>
  file.sections.find((s) => !s.invalid && s.item?.itemId === id);
const externalKey = (id) => "cognitive:external:" + hash(id);
const interrupted = "上次保存中断，需重新核对";

export async function createCognitiveStore(ctx, options = {}) {
  const fs = cognitiveFiles(ctx);
  const now = () => ctx.now?.() ?? Date.now();
  const log = ledger(ctx, now);
  const { heads, versions, ops, pending, dirty } = log;
  let index = createIndex(options);
  let tail = Promise.resolve(),
    finished = false,
    closing = false;
  const verified = new Set(),
    busy = new Set(),
    files = new Map(),
    edits = new Map(),
    tasks = new Set();
  const alerts = new Map(),
    catalog = new Map(),
    scopeErrors = new Set();
  const knownScopes = new Set([
    "global",
    ...Array.from(heads.values(), (op) => op.scope),
  ]);
  function serial(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  }
  function track(promise, reason) {
    const job = promise
      .catch(() => log.warn(reason))
      .finally(() => tasks.delete(job));
    tasks.add(job);
  }
  function snapshot(op) {
    const copy = fs.read(op.snapshot);
    check(copy.digest === op.snapshotDigest, "快照损坏");
    const value = parseOne(copy.text, op.kind);
    check(
      semantic(value) === op.digest &&
        op.version === value.version &&
        op.itemId === value.itemId,
      conflict,
    );
    return value;
  }
  function scanFile(path, kind) {
    const disk = fs.read(path);
    const cached = files.get(path);
    if (cached?.digest === disk.digest) return cached;
    const file = { ...disk, path, ...parseMarkdown(disk.text, kind) };
    files.set(path, file);
    return file;
  }
  function noteExternal(op, location, removed) {
    const id = op.itemId;
    if (busy.has(id) || pending.has(id) || log.invalid(op)) return;
    const current = location?.section.item;
    const newDigest = location
      ? hash(sectionText(location.file, location.section))
      : null;
    const prior = edits.get(id) ?? ctx.db.get(externalKey(id));
    if (removed) dirty.add(id);
    if (
      (prior?.opId === op.opId && prior.newDigest === newDigest) ||
      (prior?.opId !== op.opId && newDigest === op.snapshotDigest)
    )
      return;
    const changed = [];
    if (current)
      try {
        const prev = snapshot(op);
        for (const key of Object.keys(prev))
          if (JSON.stringify(prev[key]) !== JSON.stringify(current[key]))
            changed.push(key);
      } catch {
        changed.push("unverified");
      }
    const event = {
      opId: op.opId,
      itemId: id,
      oldDigest: op.snapshotDigest,
      newDigest,
      removed: dirty.has(id),
      changed: removed ? ["deleted"] : changed,
      recordedAt: utc(now()),
    };
    edits.set(id, event);
    track(
      log.save(externalKey(id), event, "external_edit"),
      "外部修改无法记录，请检查磁盘",
    );
  }
  function usable(op) {
    return (
      op &&
      !ctx.db.error &&
      !busy.has(op.itemId) &&
      !pending.has(op.itemId) &&
      !dirty.has(op.itemId) &&
      !log.invalid(op) &&
      (!op.automatic || verified.has(op.opId)) &&
      (!ctx.cognitiveSourceActive ||
        !op.automatic ||
        ctx.cognitiveSourceActive(structuredClone(op)) === true)
    );
  }
  function refreshScope(scope) {
    check(validScope(scope), "条目范围无效");
    const base = scopeDirectory(scope);
    const found = new Map(),
      seen = new Set(),
      errors = [];
    let reliable = true;
    for (const kind of ["memory", "standard"]) {
      const dir = base + (kind === "memory" ? "/memory" : "/judgments");
      let paths;
      try {
        paths = fs.list(dir);
      } catch {
        reliable = false;
        errors.push({ reason: "目录变化，已暂停使用" });
        continue;
      }
      for (const path of paths) {
        seen.add(path);
        try {
          const file = scanFile(path, kind);
          for (const problem of file.errors) errors.push({ ...problem, path });
          for (const section of file.sections) {
            const id = section.fields.get("条目 ID")?.value;
            if (!isRef(id)) continue;
            if (!found.has(id)) found.set(id, []);
            found.get(id).push({ file, section });
          }
        } catch {
          reliable = false;
          files.delete(path);
          errors.push({ path, reason: "文件无法核对" });
        }
      }
    }
    for (const name of files.keys())
      if (name.startsWith(base + "/") && !seen.has(name)) files.delete(name);
    for (const [id, old] of catalog)
      if (old.scope === scope) catalog.delete(id);
    for (const [id, locations] of found) {
      const loc = locations[0];
      if (locations.length > 1)
        errors.push({ itemId: id, reason: "条目 ID 重复" });
      if (
        !heads.has(id) &&
        !pending.has(id) &&
        locations.length === 1 &&
        !loc.section.invalid &&
        loc.section.item.scope === scope
      )
        catalog.set(id, { scope, ...loc });
    }
    for (const [id, op] of heads) {
      if (op.scope !== scope) continue;
      const locations = found.get(id) ?? [];
      const loc = locations.length === 1 ? locations[0] : null;
      const x = loc?.section.item;
      let problem = "";
      const removed =
        reliable &&
        !locations.length &&
        (!seen.has(op.path) || !files.get(op.path)?.errors.length);
      if (!reliable) problem = "目录或文件无法核对";
      else if (pending.has(id) || busy.has(id)) problem = interrupted;
      else if (log.invalid(op)) problem = "来源已失效";
      else if (dirty.has(id) || removed) problem = "原稿已删除";
      else if (
        !loc ||
        loc.section.invalid ||
        x?.scope !== scope ||
        semantic(x) !== op.digest
      )
        problem = "外部编辑待核对";
      else if (!usable(op)) problem = "来源待复核";
      if (reliable && (loc || removed) && !log.invalid(op))
        noteExternal(op, loc, removed);
      if (loc) catalog.set(id, { scope, ...loc });
      if (problem) {
        if (!alerts.has(id) && !busy.has(id)) log.pause([id], "unavailable");
        alerts.set(id, problem);
        index.drop(id);
      } else {
        alerts.delete(id);
        index.upsert(makeRow(x, op));
      }
    }
    if (errors.length) scopeErrors.add(scope);
    else scopeErrors.delete(scope);
    return errors;
  }
  function refresh(q) {
    const scopes = q?.scope ? [q.scope] : q ? scopeSet(q) : knownScopes;
    return [...scopes].flatMap(refreshScope);
  }
  function released(op) {
    return (
      !ctx.cognitiveReadBlocked?.(op.itemId, op.scope) &&
      (!op.legacy || ctx.cognitiveScopeReady?.(op.scope) === true)
    );
  }
  function current(q = {}) {
    refresh(q);
    const t = now();
    return index
      .get(q)
      .filter(
        (x) =>
          x.enabled &&
          relevantTime(x, t) &&
          released(heads.get(x.itemId)) &&
          usable(heads.get(x.itemId)) &&
          !alerts.has(x.itemId),
      );
  }
  function history(q = {}) {
    refresh(q);
    const cutoff = normalizeTime(q.recordedAt ?? q.asOf ?? now()),
      at = normalizeTime(q.at ?? cutoff);
    const rows = [],
      excluded = [];
    for (const [id, list] of versions) {
      if (q.itemId && q.itemId !== id) continue;
      const eligible = list.filter(
        (op) =>
          Date.parse(op.recordedAt) < cutoff ||
          (Date.parse(op.recordedAt) === cutoff &&
            op.seq <= (q.seq ?? Infinity)),
      );
      eligible.sort(
        (a, b) =>
          Date.parse(b.recordedAt) - Date.parse(a.recordedAt) || b.seq - a.seq,
      );
      for (const op of eligible) {
        if (q.version != null && op.version !== q.version) continue;
        if (!(q.scope ? op.scope === q.scope : scoped(op, q))) break;
        if (!released(op) || !usable(op) || alerts.has(id)) {
          excluded.push({
            itemId: id,
            version: op.version,
            reason: "unavailable",
          });
          if (!q.includeHistory) break;
          continue;
        }
        let x;
        try {
          x = snapshot(op);
        } catch {
          excluded.push({
            itemId: id,
            version: op.version,
            reason: "snapshot",
          });
          break;
        }
        if (!q.includeHistory && !q.version && Date.parse(x.validFrom) > at)
          continue;
        if (q.includeHistory || q.version || (x.enabled && relevantTime(x, at)))
          rows.push({ ...makeRow(x, op), text: fs.read(op.snapshot).text });
        if (!q.includeHistory) break;
      }
    }
    return structuredClone({ items: rows, excluded });
  }
  function lookup(q = {}) {
    const items =
      q.includeHistory ||
      q.version != null ||
      q.asOf != null ||
      q.recordedAt != null ||
      q.at != null
        ? history(q).items
        : q.scope
          ? (refresh(q),
            [...heads.values()]
              .filter(
                (o) =>
                  o.scope === q.scope &&
                  released(o) &&
                  usable(o) &&
                  !alerts.has(o.itemId),
              )
              .map((op) => makeRow(snapshot(op), op))
              .filter((x) => x.enabled && relevantTime(x, now())))
          : current(q);
    const rows = items.filter(
      (x) =>
        (!q.kind || x.kind === q.kind) && (!q.itemId || x.itemId === q.itemId),
    );
    return structuredClone(
      index.rank(rows, q).filter((x) => !q.matchedOnly || x.matched),
    );
  }
  function detail(id, recheck = true) {
    const op = heads.get(id);
    if (op && recheck) refreshScope(op.scope);
    const loc = catalog.get(id);
    if (!op && !loc) return;
    if (op && log.invalid(op)) return;
    const x = op ? snapshot(op) : loc.section.item;
    const actual = loc && !loc.section.invalid ? loc.section.item : null;
    const problem = op ? (alerts.get(id) ?? "") : "新增原稿待确认";
    const diskDigest = loc?.file.digest;
    const raw = loc && sectionText(loc.file, loc.section);
    const text = op ? fs.read(op.snapshot).text : raw;
    const external =
      raw && op && op.snapshotDigest !== hash(raw) ? raw : undefined;
    return structuredClone({
      ...x,
      ...(op ? makeRow(x, op) : {}),
      id,
      rev: op?.editorRev ?? op?.version ?? 0,
      cognitive: true,
      text,
      external,
      status:
        !x.enabled || actual?.enabled === false
          ? "disabled"
          : problem || x.maturity !== "active"
            ? "candidate"
            : "active",
      diskDigest,
      problem,
      path: loc?.file.path ?? op?.path,
      versions: (versions.get(id) ?? [])
        .filter((v) => !log.invalid(v))
        .map((v) => ({
          version: v.version,
          digest: v.digest,
          at: Date.parse(v.recordedAt),
          reason: v.relation,
        })),
      validFrom: x.validFrom,
      expired: !!x.validUntil && Date.parse(x.validUntil) <= now(),
      future: Date.parse(x.validFrom) > now(),
      global: x.scope === "global",
      projectId: x.scope.startsWith("project/") ? x.scope.slice(8) : null,
      from: Date.parse(x.validFrom),
      until: x.validUntil ? Date.parse(x.validUntil) : null,
      zone: "UTC",
      caseSummary: x.cases,
      cases: x.caseIds ?? [],
      shared: [],
      agents: [],
      aliases: [],
      evidence: op?.evidenceRefs.map((id) => ({ id, active: !problem })) ?? [],
      automatic: op?.automatic ?? false,
    });
  }
  function list() {
    refresh();
    const items = [];
    for (const id of new Set([...heads.keys(), ...catalog.keys()])) {
      try {
        if (heads.has(id) && !released(heads.get(id))) continue;
        const x = detail(id, false);
        if (x) items.push(x);
      } catch {
        log.warn("原稿或快照无法读取");
      }
    }
    return items;
  }
  function normalizedItem(input, prior, version) {
    const raw = input.item;
    const kind = raw.kind === "judgment" ? "standard" : raw.kind;
    const scope =
      raw.scope === "project"
        ? "project/" + raw.projectId
        : raw.scope === "work"
          ? "work/" + raw.workId
          : raw.scope;
    const value = {
      ...raw,
      kind,
      scope,
      version,
      itemId: raw.itemId ?? raw.id,
      validFrom: raw.validFrom ?? input.occurredAt ?? prior?.validFrom ?? now(),
      validUntil: raw.validUntil ?? null,
      enabled: raw.enabled ?? prior?.enabled ?? true,
      maturity: raw.maturity ?? "emerging",
    };
    if (kind === "standard") {
      value.caseIds = raw.caseIds ?? input.caseIds ?? [];
      value.trigger = raw.trigger ?? raw.conditions?.trigger ?? raw.topic;
      value.action = raw.action ?? raw.body;
      value.cases = Array.isArray(raw.cases) ? raw.cases.join("，") : raw.cases;
    } else {
      value.body = raw.body ?? raw.text;
      value.category = raw.category ?? "preference";
      value.duration = raw.duration ?? "long";
      value.purpose = raw.purpose ?? "参考";
    }
    const text = renderItem(value);
    check(Buffer.byteLength(text) <= 65536, "条目过长");
    return parseOne(text, kind);
  }
  async function verifyOp(op, verify, recover = false) {
    check(
      !log.invalid(op) &&
        op.parentOps.every((id) => ops.get(id)?.state === "confirmed"),
      "来源已失效或缺少贡献关系",
    );
    if (op.automatic) {
      check(
        op.sources.length &&
          op.evidenceRefs.length &&
          op.batchIds.length &&
          op.grantRev != null,
        "缺少依据",
      );
      const fn = verify ?? ctx.verifyCognitiveContribution;
      check(typeof fn === "function", "来源及授权待复核");
      const result = await fn(structuredClone(op));
      check(
        (recover ? result === true : result !== false) && !log.invalid(op),
        conflict,
      );
    } else if (verify)
      check((await verify(structuredClone(op))) !== false, conflict);
    check(!ctx.db.error && !log.invalid(op), conflict);
  }
  async function removePrevious(op) {
    if (!op.move) return;
    const { from, oldDigest, newDigest } = op.move;
    const old = fs.read(from);
    if (old.digest === newDigest) return;
    check(old.digest === oldDigest, conflict);
    const text = replaceSection(old.text, null, op.itemId);
    check(hash(text) === newDigest, conflict);
    const key = "cognitive:move:" + hash(op.opId);
    const move = { ...op.move, itemId: op.itemId };
    await fs.replace(from, text, oldDigest, {
      essential: true,
      tempId: op.move.opId,
      intent: () => log.save(key, { ...move, state: "intent" }, "moveIntent"),
    });
    await log.save(key, { ...move, state: "confirmed" }, "moveConfirmed");
  }
  async function confirm(op, verify, recover = false) {
    const current = heads.get(op.itemId);
    check((current?.version ?? 0) === op.baseVersion, conflict);
    const x = snapshot(op);
    check(x.enabled === op.enabled && x.maturity === op.maturity, conflict);
    const file = scanFile(op.path, op.kind);
    const section = sectionFor(file, op.itemId);
    check(
      section &&
        file.digest === op.newDigest &&
        semantic(section.item) === op.digest,
      conflict,
    );
    await verifyOp(op, verify, recover);
    await removePrevious(op);
    if (op.move) await verifyOp(op, verify, recover);
    check(
      fs.read(op.path).digest === op.newDigest && !log.invalid(op),
      conflict,
    );
    const saved = await log.put(
      { ...op, recordedAt: op.legacy ? op.recordedAt : utc(now()) },
      "confirmed",
    );
    verified.add(op.opId);
    dirty.delete(op.itemId);
    if (log.invalid(op)) throw Error("来源已失效");
    return saved;
  }
  async function recover(op, verify = ctx.verifyCognitiveContribution) {
    try {
      const { digest } = fs.read(op.path);
      const temporary =
        op.path.slice(0, op.path.lastIndexOf("/") + 1) +
        "." +
        hash(op.opId) +
        ".tmp";
      await fs.remove(temporary, op.newDigest);
      if (digest === op.oldDigest && op.oldDigest !== op.newDigest) {
        await log.put(op, "requeue");
        await fs.remove(op.snapshot, op.snapshotDigest);
      } else if (digest === op.newDigest) {
        if (op.automatic && !verify && !log.invalid(op)) return;
        await confirm(op, verify, true);
      } else throw Error(conflict);
    } catch {
      if (pending.has(op.itemId)) await log.put(op, "quarantined");
      log.warn(interrupted);
    }
  }
  function response(op) {
    return {
      ...log.summary(op),
      id: op.itemId,
      rev: op.editorRev ?? op.version,
      digest: op.digest,
      path: op.path,
    };
  }
  async function commitOne(input, verify) {
    const {
      item,
      baseVersion,
      opId = randomUUID(),
      relation = "create",
    } = input;
    const id = item?.itemId ?? item?.id;
    check(
      isRef(id) &&
        opaque(opId) &&
        isRef(relation) &&
        Number.isSafeInteger(baseVersion),
      "条目标识或预期版本缺失",
    );
    const fingerprintInput = fingerprint(input);
    const past = ops.get(opId);
    if (past) {
      check(
        past.inputDigest === fingerprintInput && !log.invalid(past),
        conflict,
      );
      if (past.state === "confirmed") return response(past);
      check(past.state === "requeue", interrupted);
    }
    const old = heads.get(id);
    check(
      input.migration || !ctx.cognitiveWriteBlocked?.(id, item.scope),
      "迁移期间已暂停写入",
    );
    check((old?.version ?? 0) === baseVersion && !pending.has(id), conflict);
    const deps = dependencies(input, old);
    if (
      old?.automatic &&
      !deps.automatic &&
      input.relation === "owner" &&
      !item.enabled
    ) {
      deps.parentOps = [old.opId];
    }
    const replacing = old && log.invalid(old) && input.recompute === true;
    if (old) {
      check(input.migration === true || released(old), conflict);
      refreshScope(old.scope);
      check(!dirty.has(id) && (!log.invalid(old) || replacing), conflict);
    }
    const previous = old && !replacing ? snapshot(old) : null;
    const from = catalog.get(id);
    if (old) {
      check(
        (replacing && !from) ||
          (from &&
            !from.section.invalid &&
            (!deps.automatic || old.automatic || input.migration === true)),
        conflict,
      );
      check(
        (replacing && !from) ||
          (from &&
            (semantic(from.section.item) === old.digest ||
              input.diskDigest === from.file.digest)),
        conflict,
      );
      check(
        !deps.automatic || !input.diskDigest || input.reverified === true,
        conflict,
      );
      check(
        input.migration ||
          !deps.automatic ||
          old.enabled ||
          item.enabled === false,
        "已停用条目不能自动恢复",
      );
    }
    if (input.diskDigest)
      check(from?.file.digest === input.diskDigest, conflict);
    const nextVersion =
      input.migration === true && item.version != null
        ? item.version
        : baseVersion + 1;
    check(
      Number.isSafeInteger(nextVersion) && nextVersion > baseVersion,
      conflict,
    );
    const editorRev =
      input.migration === true && input.legacyRev != null
        ? input.legacyRev
        : (old?.editorRev ?? baseVersion) + 1;
    check(Number.isSafeInteger(editorRev) && editorRev > 0, conflict);
    let x = normalizedItem(input, previous, nextVersion);
    if (previous) {
      check(x.kind === previous.kind, conflict);
      if (
        !input.migration &&
        deps.automatic &&
        input.occurredAt != null &&
        old.occurredAt
      )
        check(
          normalizeTime(input.occurredAt) >= Date.parse(old.occurredAt),
          "旧记录不能取代新版本",
        );
      if (
        !input.migration &&
        semantic({ ...x, version: baseVersion }) === old.digest
      ) {
        if (
          (!deps.automatic && !old.automatic) ||
          (deps.automatic &&
            old.evidenceRefs.length === deps.evidenceRefs.length &&
            deps.evidenceRefs.every((ref) => old.evidenceRefs.includes(ref)))
        )
          return response(old);
        if (deps.automatic) x = { ...x, version: baseVersion };
      }
    }
    refreshScope(x.scope);
    const source = catalog.get(id);
    check(!source || old || input.diskDigest === source.file.digest, conflict);
    const path =
      source &&
      source.section.item.topic === x.topic &&
      source.scope === x.scope
        ? source.file.path
        : topicPath(x);
    const file = scanFile(path, x.kind);
    check(!file.errors.length, "原稿有损坏的条目，请先修复");
    const moving = source && source.file.path !== path;
    if (moving) check(!sectionFor(file, id), conflict);
    if (!old && !source) check(!sectionFor(file, id), conflict);
    let text;
    if (moving) {
      const carried = replaceSection(
        sectionText(source.file, source.section),
        x,
      );
      text =
        file.text +
        (file.text && !file.text.endsWith("\n") ? "\n" : "") +
        carried;
    } else text = replaceSection(file.text, x);
    const parsed = parseMarkdown(text, x.kind),
      part = sectionFor(parsed, id);
    check(part && semantic(part.item) === semantic(x), conflict);
    const copy = text.slice(part.start, part.end);
    const op = {
      opId,
      itemId: id,
      baseVersion,
      version: x.version,
      editorRev,
      legacy: input.migration === true || old?.legacy === true,
      scope: x.scope,
      kind: x.kind,
      enabled: x.enabled,
      maturity: x.maturity,
      path,
      oldDigest: file.digest,
      newDigest: hash(text),
      digest: semantic(x),
      snapshot: "twin-private/" + randomUUID() + ".md",
      snapshotDigest: hash(copy),
      batchId: input.batchId ?? null,
      relation,
      inputDigest: fingerprintInput,
      occurredAt: utc(input.occurredAt ?? x.validFrom),
      recordedAt: utc(input.migration ? (input.recordedAt ?? now()) : now()),
      conflict:
        input.conflict === true || ["oppose", "conflict"].includes(relation),
      ...deps,
      ...(moving
        ? {
            move: {
              opId: randomUUID(),
              from: source.file.path,
              oldDigest: source.file.digest,
              newDigest: hash(replaceSection(source.file.text, null, id)),
            },
          }
        : {}),
    };
    await verifyOp(op, verify);
    busy.add(id);
    index.drop(id);
    try {
      await fs.replace(path, text, file.digest, {
        snapshot: { path: op.snapshot, text: copy },
        tempId: opId,
        essential: !x.enabled && !!old,
        intent: async () => {
          await log.put(op, "intent");
          await options.checkpoint?.("intent", op);
        },
        verify: async () => {
          await options.checkpoint?.("temporary", op);
          await verifyOp(op, verify);
        },
      });
      await options.checkpoint?.("replaced", op);
      const saved = await confirm(op, verify);
      await options.checkpoint?.("confirmed", op);
      busy.delete(id);
      if (old && old.scope !== x.scope) refreshScope(old.scope);
      refreshScope(x.scope);
      check(!alerts.has(id), conflict);
      log.pause([id], "version");
      await projectScope(x.scope);
      if (old && old.scope !== x.scope) await projectScope(old.scope);
      return response(saved);
    } catch (error) {
      if (pending.has(id)) log.warn(interrupted);
      throw error;
    } finally {
      busy.delete(id);
      knownScopes.add(x.scope);
    }
  }
  // Projections contain links only. A projection failure never turns a
  // confirmed write into a retry. Rebuild them from the authoritative files.
  async function projectScope(scope, essential = false) {
    const root = scopeDirectory(scope);
    const docs = new Map([
      ["MEMORY.md", []],
      ["JUDGMENTS.md", []],
      ["archive.md", []],
    ]);
    for (const [id, op] of heads) {
      if (op.scope !== scope || !usable(op) || alerts.has(id)) continue;
      const loc = catalog.get(id);
      if (!loc) continue;
      const x = loc.section.item;
      const target =
        !x.enabled || !relevantTime(x, now())
          ? "archive.md"
          : x.kind === "memory"
            ? "MEMORY.md"
            : "JUDGMENTS.md";
      docs
        .get(target)
        .push(
          "- [" +
            x.itemId +
            "](" +
            loc.file.path.slice(root.length + 1) +
            ") · v" +
            x.version,
        );
    }
    for (const [name, lines] of docs) {
      try {
        const path = root + "/" + name;
        const old = fs.read(path);
        const text = ["<!-- PAtrick generated -->", ...lines.sort(), ""].join(
          "\n",
        );
        if (old.text !== text)
          await fs.replace(path, text, old.digest, { essential });
      } catch {
        log.warn("目录投影未更新，可重新建立索引");
      }
    }
  }
  async function cleanup(rows) {
    const scopes = new Set();
    let complete = true;
    for (const op of rows) {
      index.drop(op.itemId);
      files.delete(op.path);
      scopes.add(op.scope);
      const id = op.itemId;
      try {
        if (heads.get(id)?.opId === op.opId) {
          refreshScope(op.scope);
          const path = catalog.get(id)?.file.path ?? op.path;
          const file = scanFile(path, op.kind),
            s = sectionFor(file, id);
          if (s) {
            // An independent local edit must never be erased by a batch.
            check(
              hash(sectionText(file, s)) === op.snapshotDigest,
              "手改原稿需核对",
            );
            const text = replaceSection(file.text, null, id);
            await fs.replace(path, text, file.digest, { essential: true });
            files.delete(path);
          } else check(!file.errors.length, "损坏原稿需核对");
          catalog.delete(id);
        }
        await fs.remove(op.snapshot, op.snapshotDigest);
      } catch {
        complete = false;
        log.warn("部分原稿需核对，已隔离，尚未清除");
      }
    }
    for (const scope of scopes) {
      refreshScope(scope);
      await projectScope(scope, true);
    }
    return { complete, affected: rows.map(log.summary) };
  }
  function invalidate(kind, ref, rev, reason) {
    const saving = log.invalidate(kind, ref, rev, reason);
    for (const op of log.affected(kind, ref, rev)) index.drop(op.itemId);
    return saving.then((rows) => serial(() => cleanup(rows)));
  }
  function policy(q) {
    const rows = current(q);
    const scopes = scopeSet(q);
    const blocked = Array.from(heads.values()).some(
      (op) =>
        op.kind === "standard" &&
        scopes.has(op.scope) &&
        alerts.has(op.itemId) &&
        !log.invalid(op),
    );
    const complete =
      finished &&
      !blocked &&
      ![...scopes].some((scope) => scopeErrors.has(scope)) &&
      !Array.from(pending.values()).some(
        (op) => scopes.has(op.scope) && op.kind === "standard",
      );
    return policyCandidates(index, rows, q, now(), complete);
  }
  function compileSessionMemoryInstructions(q) {
    if (
      !finished ||
      q.supported === false ||
      q.blindGroup ||
      q.independent ||
      q.holdout ||
      ctx.settings?.().judgmentMode === "blind"
    )
      return { instructions: "", versions: [], degraded: index.degraded };
    return compileFacts(
      index,
      current(q),
      q,
      (x) => log.grantFor(x, q, "background") ?? log.grantFor(x, q),
    );
  }
  function validateSessionMemory(q, manifest) {
    const rows = current(q);
    return (
      finished &&
      Array.isArray(manifest) &&
      manifest.every((v) => {
        const x = rows.find(
          (x) =>
            x.itemId === v.itemId &&
            x.version === v.version &&
            x.digest === v.digest,
        );
        return (
          x &&
          x.kind === "memory" &&
          x.category === "fact" &&
          v.grantRev != null &&
          (log.grantFor(x, q, "background") ?? log.grantFor(x, q))?.grantRev ===
            v.grantRev
        );
      })
    );
  }
  async function confirmExternal(id, diskDigest, verify) {
    const prior = heads.get(id);
    if (prior) refreshScope(prior.scope);
    const loc = catalog.get(id);
    check(
      loc &&
        diskDigest &&
        loc.file.digest === diskDigest &&
        !loc.section.invalid &&
        (!prior || !log.invalid(prior)),
      conflict,
    );
    const x = loc.section.item;
    check(
      x.version === (prior?.version ?? 1) && x.scope === loc.scope,
      conflict,
    );
    const proof = verify && prior?.automatic ? prior : null;
    const item = {
      ...x,
      enabled: x.enabled && prior?.enabled !== false,
      maturity: proof
        ? prior.maturity
        : x.kind === "memory" ||
            (!["unknown"].includes(x.conditions.audience) &&
              x.conditions.workType !== "unknown")
          ? "active"
          : "emerging",
    };
    const contribution = proof
      ? {
          batchId: proof.batchId,
          sources: proof.sources,
          evidenceRefs: proof.evidenceRefs,
          grantRev: proof.grantRev,
          parentOps: [proof.opId],
          reverified: true,
        }
      : {};
    return commitOne(
      {
        item,
        baseVersion: prior?.version ?? 0,
        relation: proof ? "recheck" : "owner",
        diskDigest,
        ...contribution,
      },
      verify,
    );
  }
  async function revalidate(verify = ctx.verifyCognitiveContribution) {
    if (verify)
      for (const op of [...pending.values()]) {
        if (op.automatic && !log.invalid(op)) await recover(op, verify);
      }
    for (const op of ops.values()) {
      if (!op.automatic || op.state !== "confirmed" || log.invalid(op))
        continue;
      try {
        await verifyOp(op, verify, true);
        verified.add(op.opId);
      } catch {
        verified.delete(op.opId);
        index.drop(op.itemId);
      }
    }
  }
  async function rebuild() {
    finished = false;
    index.close();
    index = createIndex(options);
    files.clear();
    catalog.clear();
    for (const scope of knownScopes) {
      if (closing) return;
      const dir = scopeDirectory(scope);
      let n = 0;
      for (const kind of ["memory", "standard"]) {
        try {
          for (const path of fs.list(
            dir + (kind === "memory" ? "/memory" : "/judgments"),
          )) {
            if (++n % 24 === 0) await yieldTurn();
            if (closing) return;
            scanFile(path, kind);
          }
        } catch {
          log.warn("部分原稿不可读，请核对目录");
        }
      }
      refreshScope(scope);
      if ([...heads.values()].some((x) => x.scope === scope))
        await projectScope(scope);
      await yieldTurn();
    }
    finished = true;
  }
  for (const op of [...pending.values()])
    if (op.state === "intent") await recover(op);
  await revalidate();
  const invalid = [...ops.values()].filter(
    (op) => op.state === "confirmed" && log.invalid(op),
  );
  if (invalid.length) await cleanup(invalid);
  const ready = serial(rebuild);
  const store = {
    ready,
    commit: (input, verify) => {
      const value = structuredClone(input);
      return serial(() => commitOne(value, verify));
    },
    lookup,
    history,
    detail,
    list,
    refresh,
    has: (id) => heads.has(id),
    scopeOf: (id) => heads.get(id)?.scope,
    isInvalid: (id) => heads.has(id) && log.invalid(heads.get(id)),
    forget: (id, rev) => {
      check(heads.get(id)?.editorRev === rev, conflict);
      return invalidate("item", id, null, "forget");
    },
    get status() {
      return {
        ready: finished,
        degraded: index.degraded,
        warnings: [...log.warnings],
        pending: [...pending.values()].map(log.summary),
        requeue: [...ops.values()]
          .filter((x) => x.state === "requeue")
          .map(log.summary),
      };
    },
    rebuild: () => serial(rebuild),
    revalidate: (verify) =>
      serial(async () => {
        await revalidate(verify);
        refresh();
      }),
    confirmExternal: (id, digest, verify) =>
      serial(() => confirmExternal(id, digest, verify)),
    affectedByBatch: (id) => log.affected("batch", id).map(log.summary),
    affectedBySource: (id, rev) =>
      log.affected("source", id, rev).map(log.summary),
    sourceInvalid: log.invalidSource,
    invalidateSource: (sourceRef, sourceRev, reason) =>
      invalidate("source", sourceRef, sourceRev, reason),
    invalidateBatch: (batchId, reason) =>
      invalidate("batch", batchId, null, reason),
    grant: (g) => log.grant(g, current(g)),
    revoke: log.revoke,
    policyCandidates: (q) => structuredClone(policy(q)),
    evaluatePolicyForQuestion: (q) =>
      structuredClone(
        resolvePolicy(
          policy(q),
          {
            ...q,
            auto:
              q.auto !== false &&
              (!ctx.settings?.().judgmentMode ||
                ctx.settings().judgmentMode === "auto"),
          },
          (x) => log.grantFor(x, q),
        ),
      ),
    compileSessionMemoryInstructions,
    validateSessionMemory,
    async flush() {
      await tail;
      await Promise.all([...tasks]);
    },
    async close() {
      closing = true;
      await store.flush();
      index.close();
    },
  };
  return store;
}

export async function installCognitiveStore(ctx, options) {
  if (ctx.cognitive) return ctx.cognitive;
  const store = await createCognitiveStore(ctx, options);
  ctx.cognitive = store;
  ctx.invalidateSource = store.invalidateSource;
  ctx.compileSessionMemoryInstructions = store.compileSessionMemoryInstructions;
  ctx.validateSessionMemory = store.validateSessionMemory;
  ctx.evaluatePolicyForQuestion = store.evaluatePolicyForQuestion;
  ctx.dispose?.push(store.close);
  return store;
}
