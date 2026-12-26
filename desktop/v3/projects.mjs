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
  const chosen = new Set();
  api.pick = async () => {
    const list = Object.keys(await roots(await ctx.pick(), dir));
    list.forEach((p) => chosen.add(p));
    return list;
  };
  ctx.selected = async (paths, old = []) => {
    const ids = await roots(paths, dir);
    if (Object.keys(ids).some((p) => !chosen.has(p) && !old.includes(p)))
      throw Error("请使用目录选择器");
    return ids;
  };
  api.project = async ({
    name,
    description = "",
    id = randomUUID(),
    rev = 0,
    roots: paths,
  }) => {
    name = name.trim().normalize("NFC");
    if (!name || !paths.length || name.length > 90 || description.length > 3000)
      throw Error("请填写项目名称和目录");
    const key = "project:" + id,
      old = db.get(key);
    const ids = await ctx.selected(paths, old?.roots);
    if (
      db
        .all("project:")
        .some((p) => p.name.toLowerCase() === name.toLowerCase() && p.id !== id)
    )
      throw Error("已有同名项目");
    return save(
      key,
      { id, name, description, roots: Object.keys(ids), ids },
      rev,
    );
  };
  api.draft = async ({ id, projectId = null, text, roots: paths = [] }) => {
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
    if (!old && !text) return;
    const ids = project?.ids || (await ctx.selected(paths, old?.roots));
    return save(
      key,
      {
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
  };
  ctx.views.push(() => ({
    works: db.all("work:"),
    projects: db.all("project:"),
  }));
}
