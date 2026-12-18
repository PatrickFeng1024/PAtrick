import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { Dialog, LocalizedError } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { allMatching, inGroups, itemKey, prepare, recheckStops, selectable, submitPlan, type BatchAction, type Plan } from './batch.js';
import { useCommands } from './CommandSession.js';
import { parseWorkList, type WorkItem } from './contracts.js';
import { useT15 } from './messages.js';

type Review = { action: BatchAction; plans: Plan[]; skipped: WorkItem[] };
const pageSize = 10;
const ReviewItems = memo(function ReviewItems({ plans }: { plans: Plan[] }) {
  return <ul className="queue-review">{plans.map(plan => <li key={plan.item.work_id}>
    {plan.item.source_locator || plan.item.work_id}{plan.description && <strong> · {plan.description}</strong>}</li>)}</ul>;
});

export function WorkList({ filter, decisions = false, empty, children }: {
  filter: string;
  decisions?: boolean;
  empty: ReactNode;
  children: (items: WorkItem[], check: (item: WorkItem) => ReactNode, busy: boolean) => ReactNode;
}) {
  const t = useT15();
  const { locale, t: common } = useLocale();
  const zh = locale === 'zh';
  const { api, scope, scopeOperations, callerId, commandJournal } = useService();
  const commands = useCommands();
  const client = useQueryClient();
  const mounted = useRef(true);
  const cancelled = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const active = () => mounted.current && !!commandJournal.scope(scope, callerId);
  const running = () => active() && !cancelled.current;
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState(new Map<string, WorkItem>());
  const [review, setReview] = useState<Review>();
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState('');
  const cursor = cursors.at(-1);
  const query = useScopedSnapshot('listWork', { state: filter, cursor, limit: pageSize }, parseWorkList,
    { projection: !cursor, refetchInterval: 10_000 });
  const snapshot = query.data;
  const page = snapshot?.data;
  const items = page?.items ?? [];
  const available = items.filter(selectable);
  const count = filter === 'open' || filter === 'awaiting_answer' || filter === 'blocked' ? page?.counts[filter] : undefined;
  const locked = !!progress || !!review || !!query.error || snapshot?.freshness !== 'fresh';
  const owner = scopeOperations.includes('owner');
  const canControl = owner || scopeOperations.includes('work.control');
  const canDelegate = decisions && (owner || scopeOperations.includes('questions.answer'));
  const editable = (canControl || canDelegate) && filter !== 'delivered';
  const checked = (item: WorkItem) => {
    const previous = selected.get(item.work_id);
    return previous && itemKey(previous) === itemKey(item);
  };
  const all = !!available.length && available.every(checked);
  const labels = zh ? { delegate: '委托决定', pause: '暂停任务', stop: '停止任务' }
    : { delegate: 'Delegate decisions', pause: 'Pause tasks', stop: 'Stop tasks' };
  const impact = zh ? {
    delegate: '采用每项绑定的推荐决定，可能继续执行或发起合并请求。没有明确推荐时，允许自填的问题会请求重新研判，其余跳过。',
    pause: '暂停后不再启动新步骤，可在任务详情中恢复。已发生的操作会保留。',
    stop: '停止后不能恢复该任务。已提交的外部操作不会撤回，运行中的步骤可能需要时间结束。',
  } : {
    delegate: 'Adopt each recommended choice. This may continue work or open a pull request. Without a recommendation, request reassessment if custom answers are allowed, otherwise skip.',
    pause: 'Prevent new steps until you resume the task from its details. Existing actions are retained.',
    stop: 'Stopped tasks cannot be resumed. External actions remain in place. Running steps may take time to stop.',
  };
  function toggle(rows: WorkItem[], on: boolean) {
    const next = new Map(selected);
    for (const item of rows) {
      if (on) next.set(item.work_id, item);
      else next.delete(item.work_id);
    }
    setSelected(next);
  }
  const check = (item: WorkItem) => editable && <input type="checkbox" disabled={locked || !selectable(item)}
    aria-label={(zh ? '选择 ' : 'Select ') + (item.source_locator || item.work_id)}
    checked={!!checked(item)} onChange={event => toggle([item], event.target.checked)} />;
  async function selectAll() {
    cancelled.current = false;
    setProgress(zh ? '正在读取全部任务…' : 'Loading all tasks…');
    setResult('');
    try {
      const next = await allMatching(api, filter, running);
      if (running()) setSelected(next);
    } catch { if (running()) setResult(zh ? '列表已变化，请刷新后重新选择。' : 'List changed. Refresh and select again.'); }
    finally { setProgress(''); }
  }
  async function preview(action: BatchAction) {
    if (!active() || locked || !selected.size) return;
    cancelled.current = false;
    setResult('');
    const rows = [...selected.values()];
    const report = (done: number) => setProgress(`${zh ? '正在核对' : 'Checking'} ${done}/${rows.length}`);
    report(0);
    const plans = await inGroups(rows, item => prepare(api, item, action, zh), running, report);
    if (!active()) return;
    setProgress('');
    if (cancelled.current) return;
    setReview({ action, plans: plans.filter((plan): plan is Plan => !!plan), skipped: rows.filter((_, index) => !plans[index]) });
  }
  async function apply() {
    if (!active() || progress || !review?.plans.length || snapshot?.freshness !== 'fresh' || query.error) return;
    cancelled.current = false;
    const report = (done: number) => setProgress(`${zh ? '正在提交' : 'Submitting'} ${done}/${review.plans.length}`);
    report(0);
    const outcomes = await inGroups(review.plans, plan => submitPlan(api, commands, plan), running, report);
    if (running() && outcomes.some(value => typeof value === 'object')) {
      setProgress(zh ? '正在核对停止结果…' : 'Checking stop receipts…');
      await recheckStops(api, review.plans, outcomes, running);
    }
    if (!active()) return;
    const remaining = [...review.skipped, ...review.plans.filter((_, index) => !outcomes[index] || outcomes[index] === 'skipped').map(plan => plan.item)];
    const done = outcomes.filter(value => value === 'done').length;
    const pending = outcomes.filter(value => value === 'pending').length;
    const stopping = outcomes.filter(value => typeof value === 'object').length;
    setResult(zh ? `已核验 ${done} 项，${stopping ? `正在停止 ${stopping} 项，` : ''}待核对 ${pending} 项，未执行 ${remaining.length} 项。${pending ? '请查看任务详情，勿重复提交。' : ''}`
      : `${done} verified, ${stopping ? `${stopping} stopping, ` : ''}${pending} awaiting confirmation, ${remaining.length} skipped.${pending ? ' Check details before retrying.' : ''}`);
    setSelected(new Map(remaining.map(item => [item.work_id, item])));
    setReview(undefined);
    setProgress('');
    setCursors([]);
    await client.invalidateQueries({ predicate: query => ['listWork', 'getQuestion', 'getWork', 'getWorkControl'].some(name => query.queryKey.includes(name)) });
  }
  return <>
    {result && <p className="queue-notice" role="status">{result}</p>}
    {query.error && <LocalizedError code={asClientError(query.error).code}
      onRetry={() => { if (cursor) setCursors([]); else void query.refetch(); }} />}
    {query.isPending && <p role="status">{t.unknown}</p>}
    {snapshot && snapshot.freshness !== 'fresh' && <p role="status">{t.snapshot}</p>}
    {!query.error && !cursor && !items.length && snapshot?.freshness === 'fresh' && !selected.size && empty}
    <div className="work-queue">
      {editable && (!!available.length || !!selected.size) && <div className="queue-tools">
        <label className="check-control"><input type="checkbox" checked={all}
          ref={input => { if (input) input.indeterminate = !all && available.some(checked); }}
          disabled={locked || !available.length} onChange={event => toggle(available, event.target.checked)} />
          {zh ? '全选本页' : 'Select page'}</label>
        {(page?.next_cursor || cursor) && <button type="button" disabled={locked} onClick={() => void selectAll()}>
          {zh ? '全选全部' : 'Select all'}</button>}
        <span>{zh ? `已选 ${selected.size} 项` : `${selected.size} selected`}</span>
        {!!selected.size && <button type="button" disabled={locked} onClick={() => setSelected(new Map())}>{zh ? '清空' : 'Clear'}</button>}
        <div className="queue-actions">
          {(decisions ? canDelegate : canControl) && <button type="button" className="primary" disabled={locked || !selected.size}
            onClick={() => void preview(decisions ? 'delegate' : 'pause')}>{decisions ? labels.delegate : labels.pause}</button>}
          {canControl && <button type="button" className="queue-stop" disabled={locked || !selected.size}
            onClick={() => void preview('stop')}>{labels.stop}</button>}
        </div>
      </div>}
      {progress && !review && <div className="queue-tools"><span role="status">{progress}</span>
        <button type="button" onClick={() => { cancelled.current = true; }}>{common('button.cancel')}</button></div>}
      {children(items, check, !!progress || !!review)}
      {(cursor || !!items.length) && <nav className="queue-pages" aria-label={zh ? '列表分页' : 'Pagination'}>
        <span>{zh ? `第 ${cursors.length + 1} 页` : `Page ${cursors.length + 1}`}
          {count !== undefined && (zh ? ` · 共 ${count} 项` : ` · ${count} items`)}</span>
        <button type="button" disabled={!!progress || !cursor} onClick={() => setCursors(cursors.slice(0, -1))}>{t.newer}</button>
        <button type="button" disabled={!!progress || !page?.next_cursor}
          onClick={() => { if (page?.next_cursor) setCursors([...cursors, page.next_cursor]); }}>{t.older}</button>
      </nav>}
    </div>
    {review && <Dialog title={`${labels[review.action]} (${review.plans.length})`} onClose={() => { if (!progress) setReview(undefined); }}>
      <p>{impact[review.action]}</p>
      {!!review.skipped.length && <p>{zh ? `${review.skipped.length} 项状态已变或不可操作，将跳过。` : `Skipping ${review.skipped.length} changed or unavailable tasks.`}</p>}
      <ReviewItems plans={review.plans} />
      {progress && <p role="status">{progress}</p>}
      <div className="actions">
        <button type="button" onClick={() => { if (progress) cancelled.current = true; else setReview(undefined); }}>
          {progress ? (zh ? '取消剩余提交' : 'Cancel remaining') : common('button.cancel')}</button>
        <button type="button" className="primary" disabled={!!progress || !review.plans.length || !!query.error || snapshot?.freshness !== 'fresh'}
          onClick={() => void apply()}>{common('button.confirm')}</button>
      </div>
    </Dialog>}
  </>;
}
