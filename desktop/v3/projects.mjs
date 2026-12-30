import { privacyRanges } from "./learning-privacy.mjs";
import { randomUUID } from "node:crypto";
import { stat, realpath, access, constants } from "node:fs/promises";
import { relative, isAbsolute, sep, basename } from "node:path";
const contains = (a, b) => {
  const r = relative(a, b);
  return !r || (!isAbsolute(r) && r !== ".." && !r.startsWith(".." + sep));
};
export async function roots(paths, dir) {
  const privateRoot = await realpath(dir),
    found = new Map();
  for (const path of paths) {
    if (!isAbsolute(path)) throw Error("请选择完整目录");
    const p = await realpath(path),
      s = await stat(p, { bigint: true });
    if (
      !s.isDirectory() ||
      contains(privateRoot, p) ||
      contains(p, privateRoot)
    )
      throw Error("目录不可用或与个人资料重叠");
    await access(p, constants.W_OK | constants.R_OK | constants.X_OK);
    if (found.has(p)) continue;
    for (const a of found.keys())
      if (
        contains(a, p) ||
        contains(p, a) ||
        basename(a).toLowerCase() === basename(p).toLowerCase()
      )
        throw Error("请移除嵌套或重名的目录");
    found.set(p, String(s.dev) + ":" + s.ino);
  }
  return Object.fromEntries([...found.entries()].sort());
}
export function installProjects(ctx) {
  const { api, db, dir, save } = ctx;
  const chosen = new Map();
  // Cache only a display title on this immutable work revision. Never use it
  // as permission to learn or disclose the work. Raw goals stay in Work.
  const titles = new WeakMap();
  function studyTitle(w) {
    if (!titles.has(w)) {
      const label =
        typeof w.goal === "string" &&
        w.goal.trim() &&
        privacyRanges(w.goal)?.length === 0
          ? w.goal.slice(0, 100)
          : "#" + w.id.slice(0, 8);
      titles.set(w, label);
    }
    return titles.get(w);
  }
  api.pick = async ({ scope = "project:new" } = {}) => {
    const ids = await roots(await ctx.pick(), dir);
    const grant = chosen.get(scope) ?? new Map();
    for (const [path, identity] of Object.entries(ids))
      grant.set(path, identity);
    chosen.set(scope, grant);
    return Object.keys(ids);
  };
  ctx.selected = async (paths, old, scope) => {
    const ids = await roots(paths, dir);
    for (const previous of ctx.previous || []) await roots(paths, previous);
    for (const [path, identity] of Object.entries(ids)) {
      if (
        old?.ids[path] !== identity &&
        chosen.get(scope)?.get(path) !== identity
      )
        throw Error("目录身份或授权已改变，请使用目录选择器重新确认");
    }
    return ids;
  };
  api.project = async ({
    name,
    description = "",
    id = randomUUID(),
    rev = 0,
    nonce,
    roots: paths,
  }) => {
    name = name.trim().normalize("NFC");
    if (!name || !paths.length || name.length > 90 || description.length > 3000)
      throw Error("请填写项目名称和目录");
    const key = "project:" + id,
      old = db.get(key);
    const scope = "project:" + (old?.id || nonce || "new");
    const ids = await ctx.selected(paths, old, scope);
    if (
      db
        .all("project:")
        .some((p) => p.name.toLowerCase() === name.toLowerCase() && p.id !== id)
    )
      throw Error("已有同名项目");
    const row = await save(
      key,
      { id, name, description, roots: Object.keys(ids), ids },
      rev,
    );
    chosen.delete(scope);
    if (old) {
      // An in-flight CLI must lose its lease as soon as this project revision
      // replaces the one authorizing the work, including pending approvals.
      for (const work of db.all("work:"))
        if (work.native && work.projectId === id && work.projectRev !== row.rev)
          ctx.cancelNative?.(work.id);
    }
    ctx.episodeLearning?.associateProjects?.();
    return row;
  };
  api.draft = async ({
    id,
    projectId = null,
    text,
    roots: paths = [],
    keepEmpty = false,
  }) => {
    const key = "work:" + id,
      old = db.get(key);
    if (
      !id ||
      typeof text !== "string" ||
      text.length > 65536 ||
      (old && (old.status !== "draft" || old.projectId !== projectId))
    )
      throw Error("草稿已变化");
    const project = projectId ? db.get("project:" + projectId) : null;
    if (projectId && !project) throw Error("项目不存在");
    if (!old && !text && keepEmpty !== true) return;
    const scope = "draft:" + id;
    const ids = project?.ids || (await ctx.selected(paths, old, scope));
    const row = await save(
      key,
      {
        autoAt: old?.autoAt,
        generation: old?.generation,
        reconciledRevision: old?.reconciledRevision,
        previousTurns: old?.previousTurns,
        initial: old?.initial,
        id,
        projectId,
        goal: text,
        status: "draft",
        messages: [],
        roots: Object.keys(ids),
        ids,
        projectRev: project?.rev || 0,
      },
      old?.rev,
    );
    chosen.delete(scope);
    return row;
  };
  ctx.views.push(() => ({
    works: db
      .all("work:")
      .filter((w) => w.status !== "draft" || !!w.goal?.trim())
      .map((w) => {
        const { copy, ...view } = w;
        delete view.forecast;
        delete view.independentAnswer;
        view.learningTitle = studyTitle(w);
        if (copy) view.copy = { cwd: copy.cwd };
        if (w.question && !w.question.manualOnly && w.status === "waiting")
          view.advice = ctx.advise?.(w, w.question);
        return view;
      }),
    projects: db.all("project:"),
  }));
}
