import { createHash } from 'node:crypto';
import { appendDomainEvent, assertRecoveryWriteAllowed, withImmediateTransaction, type SqliteDatabase } from '@patrick/storage';

type Finding = { line: number; summary: string; category: 'requirement' | 'todo' | 'fix' };
type Suggestion = Finding & {
  suggestion_id: string; source_id: string; object_id: string; revision_id: string; locator: string;
  config_revision: number; observed_seq: number; normalized_target: string;
};

const markdown = /\.(?:md|mdx|markdown)$/iu;
const requirement = /(?:需求[：:]|需要|希望|应当|应该|必须|请(?:在|为|将|给|增加|提供|实现)|待(?:实现|开发|办)|^(?:新增|改进|优化|修复|解决)|无法|缺少|\b(?:must|should|needs? to|as an? .+? i want|add support|feature request|bug|requirement)\b|^(?:implement|fix)\b)/iu;
const completed = /^(?:[-*+]\s*)?\[[xX]\]|^(?:已(?:完成|解决|修复|取消|支持|实现)|无需|不再需要|不用|取消需求|done\b|fixed\b|resolved\b|completed\b)|~~.+~~/iu;
const trivial = /^(?:(?:fix )?typos?|formatting|chore|bump)\b|^(?:排版|更正错别字|格式化|修改错别字|更新日期|调整空格)|^(?:修复|修改|优化|调整)(?:错别字|空格|排版|格式|标点)/iu;

export function analyzeSource(locator: string, bytes: Uint8Array): Finding[] {
  const prose = markdown.test(locator);
  if (!prose && !/\.(?:txt|rst|[cm]?[jt]sx?|py|swift|go|rs|java|rb|php|cs|c|cpp|h|vue|sh)$/iu.test(locator)) return [];
  const sample = bytes.subarray(0, 256 * 1024);
  if (sample.includes(0)) return [];
  const lines = new TextDecoder().decode(sample).split(/\r?\n/u);
  const findings: Finding[] = [];
  let fence = false;
  let section = false;
  for (const [index, raw] of lines.entries()) {
    if (findings.length === 12) break;
    const text = raw.trim();
    if (prose && /^(?:```|~~~)/u.test(text)) { fence = !fence; continue; }
    if (fence || text.length < 4 || text.length > 500 || /^(?:>|<!--|https?:\/\/)/iu.test(text)) continue;
    if (prose && /^#{1,6}\s/u.test(text)) {
      section = /需求|待办|功能清单|计划|requirements|backlog|todo/iu.test(text) && !/已完成|已取消|done|archive/iu.test(text);
      if (/^#+\s*(?:需求|待办|计划|功能清单|requirements|backlog|todo)$/iu.test(text)) continue;
    }
    const marker = /^(?:(?:[-*+]|[0-9]+[.)])\s+)?\[\s\]\s+|^(?:[/#*\s-]*)\b(?:TODO|FIXME)\b\s*[:：-]?\s*/iu.exec(text);
    if (!marker && !(prose || /\.(?:txt|rst)$/iu.test(locator))) continue;
    const summary = text.slice(marker?.[0].length ?? 0).replace(/^(?:#+|[-*+]|\d+[.)])\s+/u, '').trim();
    if (summary.length < 4 || completed.test(text) || completed.test(summary) || trivial.test(summary)
      || /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\[(?:debug|info|warn|error)\])|(?:已(?:经)?(?:完成|修复|实现|支持)|无需|不需要|不必|不要求|没有新需求|does not need)/iu.test(summary)
      || /(?:password|secret|api[_-]?key|token|密钥|口令)\s*[:=]|(?:github_pat_|ghp_|sk-)[\w-]{12,}/iu.test(summary)) continue;
    if (!marker && !requirement.test(summary) && !(section && /^(?:[-*+]|\d+[.)])\s/u.test(text))) continue;
    const category = /FIXME|修复|异常|无法|缺陷|\b(?:bug|fix)\b/iu.test(text) ? 'fix' : marker ? 'todo' : 'requirement';
    findings.push({ line: index + 1, summary: summary.slice(0, 240), category });
  }
  return findings;
}

export function recordSuggestions(db: SqliteDatabase, sourceId: string, objectId: string, revisionId: string,
  findings: Finding[], stamp: string) {
  if (!findings.length) return;
  const insert = db.prepare(`INSERT INTO source_suggestions
    (suggestion_id,source_id,object_id,revision_id,line,summary,category,status,updated_at)
    VALUES (?,?,?,?,?,?,?,'pending',?)
    ON CONFLICT(suggestion_id) DO UPDATE SET revision_id=excluded.revision_id,line=excluded.line,
      summary=excluded.summary,category=excluded.category,updated_at=excluded.updated_at WHERE status='pending'`);
  for (const item of findings) {
    const normalized = item.summary.normalize('NFKC').toLowerCase().replace(/[\s*`，。！？,.!?:：]+/gu, '');
    const id = createHash('sha256').update(JSON.stringify([sourceId, objectId, normalized])).digest('hex');
    insert.run(id, sourceId, objectId, revisionId, item.line, item.summary, item.category, stamp);
  }
}

const pending = `FROM source_suggestions s JOIN source_configs c USING(source_id)
  JOIN source_objects o USING(source_id,object_id)
  JOIN source_revisions r ON r.source_id=o.source_id AND r.object_id=o.object_id AND r.observed_seq=o.observed_seq
    AND r.account_id=c.account_id AND r.data_domain=c.data_domain AND s.revision_id=r.revision_id
  WHERE c.account_id=? AND c.data_domain=? AND c.connector_type IN ('github','directory')
    AND c.enabled=1 AND c.status='enabled' AND o.tombstone=0 AND s.status='pending'`;

export function readSuggestions(db: SqliteDatabase, account: string, domain: string, sourceId?: string) {
  const filter = sourceId ? ' AND s.source_id=?' : '';
  const params = sourceId ? [account, domain, sourceId] : [account, domain];
  const items = db.prepare(`SELECT s.suggestion_id,s.source_id,s.object_id,s.revision_id,s.line,s.summary,s.category,
    c.normalized_target,c.config_revision,o.locator,o.observed_seq ${pending}${filter}
    ORDER BY (lower(o.locator) GLOB '*.md*') DESC, s.updated_at DESC,s.source_id,o.locator,s.line LIMIT 61`)
    .all(...params) as Suggestion[];
  const counts = db.prepare(`SELECT count(*) AS files,
    count(*) FILTER (WHERE lower(o.locator) GLOB '*.md' OR lower(o.locator) GLOB '*.mdx' OR lower(o.locator) GLOB '*.markdown') AS markdown
    FROM source_configs c JOIN source_objects o USING(source_id) WHERE c.account_id=? AND c.data_domain=?
    AND c.enabled=1 AND c.status='enabled' AND o.tombstone=0 ${sourceId ? 'AND c.source_id=?' : ''}`)
    .get(...params) as { files: number; markdown: number };
  const overflow = items[60]?.revision_id;
  return { ...counts, items: overflow ? items.filter(item => item.revision_id !== overflow) : items };
}

export function decideSuggestions(db: SqliteDatabase, account: string, domain: string,
  choices: { suggestion_id: string; revision_id: string; config_revision: number; execute: boolean }[], stamp: string) {
  return withImmediateTransaction(db, () => {
    assertRecoveryWriteAllowed(db, domain);
    const groups = new Map<string, Suggestion[]>();
    const lookup = db.prepare(`SELECT s.*,o.observed_seq,c.config_revision ${pending}
      AND s.suggestion_id=? AND s.revision_id=? AND c.config_revision=?`);
    for (const item of choices) {
      const row = lookup.get(account, domain, item.suggestion_id, item.revision_id, item.config_revision) as Suggestion | undefined;
      if (!row) throw new Error('SOURCE_SUGGESTION_STALE');
      db.prepare('UPDATE source_suggestions SET status=?,updated_at=? WHERE suggestion_id=?')
        .run(item.execute ? 'approved' : 'dismissed', stamp, item.suggestion_id);
      if (item.execute) groups.set(row.revision_id, [...groups.get(row.revision_id) ?? [], row]);
    }
    for (const [revisionId, rows] of groups) {
      const row = rows[0]!;
      if (db.prepare("SELECT 1 FROM source_suggestions WHERE revision_id=? AND status='pending'").get(revisionId)) {
        throw new Error('SOURCE_SUGGESTION_STALE');
      }
      appendDomainEvent(db, {
        eventId: `work:${revisionId}`, aggregateId: row.object_id, aggregateVersion: row.observed_seq,
        accountId: account, dataDomain: domain, destination: 'source-work',
        payload: { admitted: true, objectId: row.object_id, sourceId: row.source_id, revisionId,
          kind: row.observed_seq === 1 ? 'create' : 'modify', suggestions: rows.map(item => item.suggestion_id) },
      });
    }
    return { tasks: groups.size, reviewed: choices.length };
  });
}
