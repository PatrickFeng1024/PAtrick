import type { SqliteDatabase } from '@patrick/storage';
import { decideSuggestions, readSuggestions, recordSuggestions } from '../../packages/integrations/sources/suggestions.js';

export function approveFixture(db: SqliteDatabase, sourceId: string) {
  const rows = db.prepare(`SELECT r.* FROM source_objects o JOIN source_revisions r USING(source_id,object_id,observed_seq)
    WHERE o.source_id=? AND o.tombstone=0 AND NOT EXISTS(SELECT 1 FROM source_suggestions s
      WHERE s.revision_id=r.revision_id AND s.status='approved')`).all(sourceId) as Array<{
      object_id: string; revision_id: string; account_id: string; data_domain: string; created_at: string;
    }>;
  for (const row of rows) {
    recordSuggestions(db, sourceId, row.object_id, row.revision_id,
      [{ line: 1, category: 'requirement', summary: `Review fixture ${row.revision_id}` }], row.created_at);
  }
  const first = rows[0];
  if (!first) return;
  const items = readSuggestions(db, first.account_id, first.data_domain, sourceId).items;
  decideSuggestions(db, first.account_id, first.data_domain, items.map(item => ({ ...item, execute: true })), first.created_at);
}
