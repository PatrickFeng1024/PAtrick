import { useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { sameScope } from '../../api/events.js';
import { ClientError, type ReadData } from '../../api/client.js';
import { Dialog, LocalizedError } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';

type Finding = ReadData<'getSourceSuggestions'>['items'][number];
const key = (item: Finding) => `${item.suggestion_id}:${item.revision_id}:${item.config_revision}`;
const sourceLabel = (target: string) => /^(?:[a-z]:)?[/\\]/iu.test(target)
  ? target.split(/[/\\]/u).filter(Boolean).at(-1) ?? target : target;

export function SourceSuggestions({ sourceId, showSummary }: { sourceId?: string; showSummary?: boolean }) {
  const { api, scope, callerId, scopeOperations } = useService();
  const queryClient = useQueryClient();
  const { locale } = useLocale();
  const zh = locale === 'zh';
  const owner = scopeOperations.includes('owner');
  const query = useScopedSnapshot('getSourceSuggestions', { source_id: sourceId, domain: scope?.data_domain },
    { enabled: owner, refetchInterval: showSummary ? 4000 : 15000 });
  const [selected, setSelected] = useState<string[]>([]);
  const [review, setReview] = useState<{ items: Finding[]; execute: string[] }>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ClientError>();
  const [notice, setNotice] = useState<{ tasks: number; next?: string }>();
  const data = query.data?.data;
  if (!scope || !callerId || !owner) return null;
  if (query.error && showSummary) return <LocalizedError code={asClientError(query.error).code} onRetry={() => void query.refetch()} />;
  const items = data?.items ?? [];
  const showNotice = notice && notice.next === items[0]?.suggestion_id;
  if (!showNotice && !review && !items.length && (!showSummary || !data?.files)) return null;
  const chosen = items.filter(item => selected.includes(key(item)));
  const locked = query.data?.freshness !== 'fresh' || !!query.error || sending;
  const categories = zh ? { requirement: '需求', todo: '待办', fix: '修复' } : { requirement: 'Requirement', todo: 'To do', fix: 'Fix' };
  async function decide() {
    if (!scope || !callerId || !review || locked) return;
    setSending(true);
    setError(undefined);
    try {
      const response = await api.write('reviewSourceSuggestions', {}, {
        request_scope: { ...scope, caller_id: callerId },
        choices: review.items.map(item => ({ suggestion_id: item.suggestion_id, revision_id: item.revision_id,
          config_revision: item.config_revision, execute: review.execute.includes(key(item)) })),
      });
      if (!sameScope(response.scope, scope)) throw new ClientError('INVALID_RESPONSE');
      setSelected([]);
      await queryClient.invalidateQueries({ predicate: entry => entry.queryKey.includes('getSourceSuggestions'), refetchType: 'none' });
      const refreshed = await query.refetch();
      setNotice({ tasks: response.data.tasks, next: refreshed.data?.data.items[0]?.suggestion_id });
    } catch (cause) {
      setError(asClientError(cause));
      await query.refetch();
    } finally {
      setSending(false);
      setReview(undefined);
    }
  }
  const dismiss = zh ? '都不做' : 'Dismiss all';
  const execute = zh ? '执行选中项' : 'Start selected';
  return <section className="card source-suggestions" aria-label={zh ? '采集建议' : 'Source suggestions'}>
    <h2>{items.length ? (zh ? '哪些事情值得做？' : 'What would you like to do?') : zh ? '采集分析' : 'Source analysis'}</h2>
    {data && <p className="muted">{zh ? `共 ${data.files} 个文件，其中 ${data.markdown} 个 Markdown 文件。`
      : `${data.files} files, including ${data.markdown} Markdown files. `}
      {items.length ? (zh ? `本批有 ${items.length} 项建议，确认后才会创建任务。` : `${items.length} suggestions in this batch. Review to start work.`)
        : zh ? '暂无新的明确需求。' : 'No new requirements detected.'}</p>}
    {showNotice && <p role="status">{notice.tasks ? <>
      {zh ? `已确认 ${notice.tasks} 个任务，等待调度。` : `${notice.tasks} task(s) queued.`}{' '}
      <Link to="/work">{zh ? '查看任务' : 'View work'}</Link>
    </> : zh ? '已忽略这批建议，不会创建任务。' : 'Suggestions dismissed. No tasks created.'}</p>}
    {error && <LocalizedError code={error.code} />}
    {!!items.length && <>
      <div className="finding-list">{items.map(item => <label key={key(item)}>
        <input type="checkbox" checked={selected.includes(key(item))} disabled={locked}
          onChange={event => setSelected(event.target.checked ? [...selected, key(item)] : selected.filter(value => value !== key(item)))} />
        <span>{item.summary}<small title={item.normalized_target}>{categories[item.category]} · {!sourceId &&
          `${sourceLabel(item.normalized_target)} / `}{item.locator}
          {zh ? ` · 第 ${item.line} 行` : ` · Line ${item.line}`}</small></span>
      </label>)}</div>
      <div className="actions">
        <button type="button" disabled={locked} onClick={() => setReview({ items, execute: [] })}>{dismiss}</button>
        <button type="button" className="primary" disabled={locked || !chosen.length}
          onClick={() => setReview({ items, execute: chosen.map(key) })}>{execute} ({chosen.length})</button>
      </div>
    </>}
    {review && <Dialog title={review.execute.length ? execute : dismiss} onClose={() => { if (!sending) setReview(undefined); }}>
      <p>{zh ? `将执行 ${review.execute.length} 项，忽略其余 ${review.items.length - review.execute.length} 项。同一文件的事项将合并为一个任务。`
        : `Start ${review.execute.length}, dismiss ${review.items.length - review.execute.length}. Items from the same file share one task.`}</p>
      <ul>{review.items.filter(item => review.execute.includes(key(item))).map(item => <li key={key(item)}>{item.summary}</li>)}</ul>
      <div className="actions">
        <button type="button" disabled={sending} onClick={() => setReview(undefined)}>{zh ? '取消' : 'Cancel'}</button>
        <button type="button" className="primary" disabled={locked} onClick={() => void decide()}>{zh ? '确认' : 'Confirm'}</button>
      </div>
    </Dialog>}
  </section>;
}
