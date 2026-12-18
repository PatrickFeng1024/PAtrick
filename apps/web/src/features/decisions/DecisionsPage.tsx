import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { EmptyState } from '../../components/EmptyState.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { LocalizedError } from '../../components/shared.js';
import { SourceSuggestions } from '../collection/SourceSuggestions.js';
import { useCommands } from '../work/CommandSession.js';
import { parseQuestion, safeResource, type WorkItem } from '../work/contracts.js';
import { useT15 } from '../work/messages.js';
import { WorkList } from '../work/WorkList.js';
import { DecisionCard } from './DecisionCard.js';
import { decisionText } from './decisionText.js';

type CardRef = { questionId: string; workId: string; item?: WorkItem };

export function DecisionsPage() {
  const [params] = useSearchParams();
  const { t: text } = useLocale();
  const { accessGeneration } = useService();
  const t = useT15();
  const commands = useCommands();
  const [retained, setRetained] = useState<CardRef[]>([]);
  const selected = safeResource(params.get('question'));
  const selectedWork = safeResource(params.get('work'));
  const extra = new Map<string, CardRef>();
  for (const reference of retained) extra.set(reference.questionId, reference);
  for (const { intent } of Object.values(commands.attempts)) {
    if (intent.batch || intent.operation !== 'submitAnswer' || typeof intent.command.payload !== 'object' || !intent.command.payload) continue;
    const payload = intent.command.payload as { question_id?: string; work_id?: string };
    const questionId = safeResource(payload.question_id);
    const workId = safeResource(payload.work_id);
    if (questionId && workId) extra.set(questionId, { questionId, workId });
  }
  if (selected && selectedWork) extra.set(selected, { questionId: selected, workId: selectedWork });
  return <>
    <SourceSuggestions />
    <WorkList key={accessGeneration} filter="awaiting_answer" decisions empty={!extra.size &&
      <EmptyState icon="decisions" title={t.noDecisions} description={text('empty.decisionsHint')}>
        <Link className="primary" to="/work">{text('empty.viewWork')}</Link>
      </EmptyState>}>
      {(items, check, busy) => {
        const known = new Map<string, CardRef>();
        for (const item of items) {
          if (item.question_id) known.set(item.question_id, { questionId: item.question_id, workId: item.work_id, item });
        }
        if (!busy) for (const [id, ref] of extra) if (!known.has(id)) known.set(id, ref);
        const cards = [...known.values()].sort((left, right) => Number(right.questionId === selected) - Number(left.questionId === selected));
        return <ul className="queue-list">{cards.map(({ questionId, workId, item }, index) =>
          <BoundDecision key={questionId} questionId={questionId} workId={workId} busy={busy}
            initial={index === 0 || !item} linked={selected === questionId} check={item && check(item)}
            retain={() => setRetained(prior => prior.some(reference => reference.questionId === questionId)
              ? prior : [...prior, { questionId, workId }])} />)}</ul>;
      }}
    </WorkList>
  </>;
}

function BoundDecision({ questionId, workId, retain, initial, linked, check, busy }: CardRef & {
  retain: () => void; initial: boolean; linked: boolean; check: ReactNode; busy: boolean;
}) {
  const t = useT15();
  const zh = useLocale().locale === 'zh';
  const [state, setState] = useState({ linked, expanded: initial });
  const expanded = state.linked === linked ? state.expanded : linked;
  const question = useScopedSnapshot('getQuestion', { id: questionId }, parseQuestion, { refetchInterval: expanded ? 10_000 : 30_000 });
  if (question.error) return <li><LocalizedError code={asClientError(question.error).code} onRetry={() => void question.refetch()} /></li>;
  const card = question.data?.data;
  if (!card) return <li className="queue-row" role="status">{t.unknown}</li>;
  if (card.question_id !== questionId || card.work_id !== workId) return <li><LocalizedError code="INVALID_RESPONSE" /></li>;
  const title = card.title && decisionText(card.title, zh, '');
  return <li>
    <div className="queue-row">{check}
      <button type="button" className="queue-expand" aria-expanded={expanded}
        onClick={() => setState({ linked, expanded: !expanded })}>
        <span className="queue-title"><strong>{title || card.source_locator || `${t.decision} ${questionId}`}</strong>
          <small>{title && card.source_locator ? `${card.source_locator} · ` : ''}{workId}</small></span>
        <span className="queue-tag">{card.status === 'open' ? t.awaiting_answer : t.closeQuestion}</span>
        <span aria-hidden="true">{expanded ? '−' : '+'}</span>
      </button>
    </div>
    {expanded && <DecisionCard card={card} retain={retain} refresh={() => void question.refetch()}
      stale={busy || question.data?.freshness !== 'fresh'} />}
  </li>;
}
