import type { ReactNode } from 'react';
import { asClientError } from '../api/query.js';
import { useLocale } from '../i18n/LocaleProvider.js';
import { Icon } from './icons.js';
import { LocalizedError } from './shared.js';
import './empty-state.css';

export function EmptyState({ icon, title, description, children }: {
  icon: 'decisions' | 'work' | 'standards' | 'knowledge' | 'delegations';
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return <section className="empty-state">
    <span className="empty-icon" aria-hidden="true"><Icon name={icon} /></span>
    <h2>{title}</h2>
    <p>{description}</p>
    {children}
  </section>;
}

export function ListStatus({ query }: {
  query: { error: unknown; isPending: boolean; data?: { freshness: string }; refetch: () => Promise<unknown> };
}) {
  const { t } = useLocale();
  if (query.error) return <LocalizedError code={asClientError(query.error).code} onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p role="status">{t('status.loading')}</p>;
  if (query.data?.freshness !== 'fresh') return <p role="status">{t(query.data?.freshness === 'stale' ? 'status.stale' : 'status.unknown')}</p>;
  return null;
}
