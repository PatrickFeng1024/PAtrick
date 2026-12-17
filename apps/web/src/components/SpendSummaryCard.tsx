import { useEffect, useState } from 'react';
import type { SpendSummaryDto } from '../api/client.js';
import { useService } from '../api/query.js';
import { useLocale } from '../i18n/LocaleProvider.js';
import './workspace.css';

const COPY = {
  zh: {
    heading: '模型用量',
    subtitle: '所有时间的累计用量与近期调用记录。',
    unavailable: '暂时无法读取模型用量。',
    failed: '调用失败',
    calls: '总调用数',
    okCalls: '成功',
    quotaCalls: '额度不足',
    tokens: '总 Tokens',
    cost: '累计费用 (USD)',
    colTime: '时间',
    colBackend: '后端 / 模型',
    colTokens: 'Tokens (In/Out)',
    colStatus: '状态',
    colCost: '费用 ($)',
    empty: '还没有模型调用记录。',
  },
  en: {
    heading: 'Model usage',
    subtitle: 'All-time totals and recent calls.',
    unavailable: 'Model usage is unavailable.',
    failed: 'Failed',
    calls: 'Calls',
    okCalls: 'OK',
    quotaCalls: 'Quota Exceeded',
    tokens: 'Total Tokens',
    cost: 'Total Cost (USD)',
    colTime: 'Time',
    colBackend: 'Backend / Model',
    colTokens: 'Tokens (In/Out)',
    colStatus: 'Status',
    colCost: 'Cost ($)',
    empty: 'No model calls have been recorded yet.',
  },
} as const;

export function SpendSummaryCard({ limit = 25, initialSummary }: { limit?: number; initialSummary?: SpendSummaryDto }) {
  const { locale, t } = useLocale();
  const copy = COPY[locale];
  const service = useService() as { api?: ReturnType<typeof useService>['api'] } | null;
  const api = service?.api;
  const hasApi = Boolean(api && typeof api.readSpendSummary === 'function');

  const [summary, setSummary] = useState<SpendSummaryDto | null>(initialSummary ?? null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);

  useEffect(() => {
    if (!api || typeof api.readSpendSummary !== 'function') return;
    const request = new AbortController();
    setFailed(false);
    void api.readSpendSummary({ limit }, { signal: request.signal })
      .then((res) => {
        if (!request.signal.aborted) setSummary(res);
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [api, limit, attempt]);

  if (!hasApi && !initialSummary) return null;

  return (
    <section className="stats-usage" data-testid="stats-spend-summary">
      <h2>{copy.heading}</h2>
      {failed ? <div role="alert"><p>{copy.unavailable}</p>
        <button type="button" onClick={() => retry((prior) => prior + 1)}>{t('button.retry')}</button>
      </div> : !summary ? <p role="status">{t('status.loading')}</p> : summary.totals.calls === 0 ? (
        <p>{copy.empty}</p>
      ) : (
        <>
          <p>{copy.subtitle}</p>
          <div className="diff-stats">
            <span>{copy.calls}: {summary.totals.calls}</span>
            <span>{copy.okCalls}: {summary.totals.ok_calls}</span>
            <span>{copy.quotaCalls}: {summary.totals.quota_exceeded_calls}</span>
            <span>{copy.tokens}: {summary.totals.total_tokens}</span>
            <span>{copy.cost}: ${(summary.totals.cost_micros / 1_000_000).toFixed(4)}</span>
          </div>

          {summary.recent.length > 0 && (
            <div className="stats-history"><table className="spend-table">
              <thead>
                <tr>
                  <th>{copy.colTime}</th>
                  <th>{copy.colBackend}</th>
                  <th>{copy.colTokens}</th>
                  <th>{copy.colStatus}</th>
                  <th>{copy.colCost}</th>
                </tr>
              </thead>
              <tbody>
                {summary.recent.map((row) => (
                  <tr key={row.spend_id}>
                    <td>{row.created_at}</td>
                    <td><code>{row.backend}</code> · {row.provider}/{row.model}</td>
                    <td>{row.input_tokens} / {row.output_tokens}</td>
                    <td>{row.status === 'ok' ? copy.okCalls : row.status === 'quota_exceeded' ? copy.quotaCalls : copy.failed}</td>
                    <td>${(row.cost_micros / 1_000_000).toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </>
      )}
    </section>
  );
}
