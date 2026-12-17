import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { EmptyState } from '../../components/EmptyState.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { LocalizedError } from '../../components/shared.js';
import { useT15 } from './messages.js';
import { parseWorkList } from './contracts.js';
import { decisionPath } from '../decisions/paths.js';

const filters = ['open', 'awaiting_answer', 'blocked', 'delivered', 'all'] as const;
type Filter = typeof filters[number];

export function WorkPage() {
  const t = useT15();
  const [params, setParams] = useSearchParams();
  const filter = filters.find((candidate) => candidate === params.get('state')) ?? 'open';
  const select = (state: Filter) => setParams((prior) => {
    const next = new URLSearchParams(prior);
    next.set('state', state);
    return next;
  });
  return <section aria-label={t.open}>
    <label className="work-filter">{t.filter}
      <select value={filter} onChange={(event) => select(event.target.value as Filter)}>
        {filters.map((value) => <option key={value} value={value}>{t[value]}</option>)}
      </select>
    </label>
    <FilteredWork key={filter} filter={filter} select={select} />
  </section>;
}

function FilteredWork({ filter, select }: { filter: Filter; select: (filter: Filter) => void }) {
  const t = useT15();
  const { t: text } = useLocale();
  const { scopeOperations } = useService();
  const canAdd = filter === 'open' && scopeOperations.includes('owner');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const work = useScopedSnapshot('listWork', { state: filter, cursor }, parseWorkList, { projection: !cursor });
  const snapshot = work.data;
  return <>
    {work.isPending && <p role="status">{t.unknown}</p>}
    {work.error && <LocalizedError code={asClientError(work.error).code}
      onRetry={() => { if (cursor) setCursors([]); else void work.refetch(); }} />}
    {snapshot && <>
      {snapshot.freshness !== 'fresh' && <p role="status">{snapshot.freshness === 'unknown' ? t.unknown : t.snapshot}</p>}
      {!work.error && !cursor && !snapshot.data.items.length && snapshot.freshness === 'fresh' &&
        <EmptyState icon="work" title={t.emptyWork} description={text(canAdd ? 'empty.workHint' : 'empty.filterHint')}>
          {canAdd && <Link className="primary" to="/settings/collection">{text('empty.addSource')}</Link>}
          {filter !== 'open' && <button className="primary" type="button" onClick={() => select('open')}>{text('empty.reset')}</button>}
        </EmptyState>}
      {snapshot.data.items.map((item) => <article key={item.work_id} className="card">
        <h2><Link to={'/work/' + encodeURIComponent(item.work_id)}>{item.work_id}</Link></h2>
        <p>{t[item.state]}</p>
        {item.question_id && item.state === 'awaiting_answer' &&
          <Link to={decisionPath(item.question_id, item.work_id)}>{t.originalQuestion} {item.question_id}</Link>}
      </article>)}
      {(cursor || snapshot.data.next_cursor) && <div className="actions">
        {cursor && <button type="button" onClick={() => setCursors((prior) => prior.slice(0, -1))}>{t.newer}</button>}
        {snapshot.data.next_cursor && <button type="button" onClick={() => {
          const next = snapshot.data.next_cursor;
          if (next) setCursors((prior) => [...prior, next]);
        }}>{t.older}</button>}
      </div>}
    </>}
  </>;
}
