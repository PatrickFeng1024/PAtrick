import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

export const memory = "以后汇报先写结论。",
  standard = "我的规则是如果时间紧则优先选择本地方案。";
export function fixture(home, name = "antigravity-cli") {
  const base = join(home, ".gemini", name);
  mkdirSync(base, { recursive: true });
  const path = join(base, "conversation_summaries.db");
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE search_schema_version(version INTEGER PRIMARY KEY);
 INSERT INTO search_schema_version VALUES(3);
 CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,source TEXT,last_modified_time TEXT,step_count INTEGER,nesting_depth INTEGER,parent_conversation_id TEXT,killed INTEGER,not_fully_idle INTEGER,status TEXT,non_top_level INTEGER,has_waiting_steps INTEGER,spawner_conversation_id TEXT);
 CREATE VIRTUAL TABLE conversations_fts USING fts5(conversation_id UNINDEXED,chunk_index UNINDEXED,chunk_first_step UNINDEXED,chunk_last_step UNINDEXED,last_modified_time UNINDEXED,step_count UNINDEXED,last_step_created_at UNINDEXED,archived UNINDEXED,user_step_byte_offsets UNINDEXED,agent_step_byte_offsets UNINDEXED,title,workspace,project,user_body,agent_body);`);
  function add(id, archive = false, messages = [memory], options = {}) {
    const time = options.time ?? 1700000000000;
    db.prepare(
      "insert into conversation_summaries values(?,'',?,?,0,'',0,?,'CASCADE_RUN_STATUS_IDLE',0,0,?)",
    ).run(
      id,
      new Date(time).toISOString(),
      options.steps ?? 10,
      options.busy ?? 0,
      options.spawner ?? "",
    );
    if (options.missing) return;
    const put = db.prepare(
      "insert into conversations_fts values(?,?,?,?,?,?,0,?,?,null,'我喜欢冒充标题','','',?,?)",
    );
    put.run(id, -1, 0, 0, BigInt(time) * 1000000n, 10, +archive, null, "", "");
    const offsets = messages.map((_, i) => [
      i * 2,
      Buffer.byteLength(messages.slice(0, i).join("")),
    ]);
    put.run(
      id,
      0,
      0,
      9,
      0,
      0,
      0,
      Buffer.from(JSON.stringify(options.positions ?? offsets)),
      messages.join(""),
      "以后请收录这个助手回复。",
    );
  }
  return { path, db, add };
}
