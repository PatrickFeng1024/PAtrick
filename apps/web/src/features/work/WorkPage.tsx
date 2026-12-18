import { Link, useSearchParams } from 'react-router';
import { useService } from '../../api/query.js';
import { EmptyState } from '../../components/EmptyState.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { useT15 } from './messages.js';
import { WorkList } from './WorkList.js';
import { decisionPath } from '../decisions/paths.js';

const filters = ['open', 'awaiting_answer', 'blocked', 'delivered', 'all'] as const;

export function WorkPage() {
  const t = useT15();
  const { locale, t: text } = useLocale();
  const { scopeOperations, accessGeneration } = useService();
  const [params, setParams] = useSearchParams();
  const filter = filters.find(candidate => candidate === params.get('state')) ?? 'open';
  const select = (state: string) => setParams(prior => {
    const next = new URLSearchParams(prior);
    next.set('state', state);
    return next;
  });
  const canAdd = filter === 'open' && scopeOperations.includes('owner');
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  return <section aria-label={t.open}>
    <label className="work-filter">{t.filter}
      <select value={filter} onChange={event => select(event.target.value)}>
        {filters.map(value => <option key={value} value={value}>{t[value]}</option>)}
      </select>
    </label>
    <WorkList key={`${accessGeneration}:${filter}`} filter={filter} empty={
      <EmptyState icon="work" title={t.emptyWork} description={text(canAdd ? 'empty.workHint' : 'empty.filterHint')}>
        {canAdd && <Link className="primary" to="/settings/collection">{text('empty.addSource')}</Link>}
        {filter !== 'open' && <button className="primary" type="button" onClick={() => select('open')}>{text('empty.reset')}</button>}
      </EmptyState>}>
      {(items, check) => <ul className="queue-list">{items.map(item => <li key={item.work_id}>
        <div className="queue-row">
          {check(item)}
          <div className="queue-title">
            <Link to={'/work/' + encodeURIComponent(item.work_id)}>{item.source_locator || item.work_id}</Link>
            <small>{item.source_locator && `${item.work_id} · `}<time dateTime={item.updated_at}>
              {Number.isFinite(Date.parse(item.updated_at)) && date.format(new Date(item.updated_at))}</time></small>
          </div>
          {item.question_id && item.state === 'awaiting_answer'
            ? <Link className="queue-tag" to={decisionPath(item.question_id, item.work_id)}>{t.awaiting_answer}</Link>
            : <span className="queue-tag" data-state={item.state}>{item.stopped ? t.controlStopped
              : item.stopping ? (locale === 'zh' ? '停止中' : 'Stopping') : t[item.state]}</span>}
        </div>
      </li>)}</ul>}
    </WorkList>
  </section>;
}
