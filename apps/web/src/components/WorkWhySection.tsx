import { useEffect, useState } from 'react';
import type { WorkWhyDto } from '../api/client.js';
import { useService } from '../api/query.js';
import { useLocale } from '../i18n/LocaleProvider.js';
import './workspace.css';

const COPY = {
  zh: {
    heading: '执行记录与模型用量',
    quotaTitle: '模型额度已用尽',
    quotaDesc: '请检查模型服务的剩余额度，或在执行设置中切换模型后重试。',
    loading: '正在加载执行记录…',
    unavailable: '暂时无法读取执行记录。',
    empty: '这项工作还没有执行记录或模型费用。',
    causalityTitle: '查看执行步骤',
    hubEventsTitle: '查看事件详情',
    spendTitle: '本次用量',
    calls: '调用次数',
    tokens: '总 Tokens',
    cost: '费用 ($)',
  },
  en: {
    heading: 'Execution history and model usage',
    quotaTitle: 'Model quota exceeded',
    quotaDesc: 'Check your provider quota or switch models in execution settings before trying again.',
    loading: 'Loading execution history…',
    unavailable: 'Execution history is unavailable.',
    empty: 'No execution history or model usage for this task yet.',
    causalityTitle: 'View execution steps',
    hubEventsTitle: 'View event details',
    spendTitle: 'Work Spend Summary',
    calls: 'Calls',
    tokens: 'Total Tokens',
    cost: 'Cost ($)',
  },
} as const;

function formatUsdMicros(micros: number): string {
  return (micros / 1_000_000).toFixed(4);
}

export function WorkWhySection({ workId, initialWhy }: { workId: string; initialWhy?: WorkWhyDto }) {
  const { locale, t } = useLocale();
  const copy = COPY[locale];
  const service = useService() as { api?: ReturnType<typeof useService>['api'] } | null;
  const api = service?.api;
  const hasApi = Boolean(api && typeof api.readWorkWhy === 'function');

  const [why, setWhy] = useState<WorkWhyDto | null>(initialWhy ?? null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (!api || typeof api.readWorkWhy !== 'function') return;
    let active = true;
    setWhy(initialWhy ?? null);
    setFailed(false);
    setLoading(true);
    void api.readWorkWhy(workId)
      .then((res) => {
        if (active) setWhy(res);
      })
      .catch(() => {
        if (active) setFailed(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, workId, initialWhy, attempt]);

  if (!hasApi && !initialWhy) return null;

  const quotaEntry = why?.entries.find((e) => e.detail?.code === 'QUOTA_EXCEEDED' || e.kind === 'quota_exceeded');
  const quotaSpend = why?.spend.recent.find((row) => row.status === 'quota_exceeded');
  const quotaExceeded = Boolean(
    quotaEntry
    || quotaSpend
    || (why?.spend.totals.quota_exceeded_calls ?? 0) > 0,
  );

  return (
    <section className="card" data-testid="work-why-panel">
      <h3>{copy.heading}</h3>

      {quotaExceeded && (
        <div className="quota-alert" role="alert" data-testid="quota-exceeded-banner">
          <strong>{copy.quotaTitle}</strong>
          <p>{copy.quotaDesc}</p>
        </div>
      )}

      {loading && <p role="status">{copy.loading}</p>}
      {failed && <div role="alert"><p>{copy.unavailable}</p>
        <button type="button" onClick={() => retry((prior) => prior + 1)}>{t('button.retry')}</button>
      </div>}

      {!loading && why && why.entries.length === 0 && why.hub_events.length === 0 && why.spend.totals.calls === 0 && (
        <p>{copy.empty}</p>
      )}

      {why && why.spend.totals.calls > 0 && (
        <div className="diff-stats" data-testid="work-why-spend">
          <span>{copy.spendTitle}:</span>
          <span>{copy.calls}: {why.spend.totals.calls}</span>
          <span>{copy.tokens}: {why.spend.totals.total_tokens}</span>
          <span>{copy.cost}: ${formatUsdMicros(why.spend.totals.cost_micros)}</span>
        </div>
      )}

      {why && why.entries.length > 0 && (
        <details>
          <summary>{copy.causalityTitle}</summary>
          <ol>
            {why.entries.map((entry) => (
              <li key={entry.trace_id}>
                <strong>{entry.kind}</strong> ({entry.actor}) · gen {entry.generation}: {entry.summary}
                {' · '}
                <time dateTime={entry.created_at}>{entry.created_at}</time>
              </li>
            ))}
          </ol>
        </details>
      )}

      {why && why.hub_events.length > 0 && (
        <details>
          <summary>{copy.hubEventsTitle}</summary>
          <ol>
            {why.hub_events.map((ev) => (
              <li key={`${ev.event_id}-${ev.hub_event}`}>
                <code>{ev.kind}</code> root={ev.root} cause={ev.cause} gen={ev.generation} hops={ev.hops}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
