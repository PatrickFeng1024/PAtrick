import { useId, useState } from 'react';
import { Link } from 'react-router';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { LocalizedError, SafeMarkdown } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { browserDrafts } from '../../state/browserDrafts.js';
import type { DraftKey } from '../../state/drafts.js';
import { useCommands } from '../work/CommandSession.js';
import { parseAnswerReceipt, receiptResource } from '../work/contracts.js';
import type { Question } from '../work/contracts.js';
import { useT15 } from '../work/messages.js';
import { decisionPath } from './paths.js';
import { clarify, optionLabel, reassess } from './decisionText.js';
import { useDecisionText } from './useDecisionText.js';

export type CardAnswer = { kind: 'option'; option_id: string } | { kind: 'custom'; raw_text: string };

/** The risk a person needs before choosing: how this option differs, or what it still misses. */
function optionRisk(option: Question['options'][number]): string | null {
  if (option.difference) return option.difference;
  return option.missing.length > 0 ? option.missing.join('、') : null;
}

export function answerPayload(card: Question, answer: CardAnswer) {
  const { work_id, generation, question_id, question_version, proposal_revision, options_hash } = card;
  return { work_id, generation, question_id, question_version, proposal_revision, options_hash, answer };
}

type LocalDraft = { binding: string; text: string; selected?: { kind: 'custom' } | { kind: 'option'; id: string } | { kind: 'prompt'; text: string } };

export function DecisionCard({ card, refresh, retain, stale = false }: {
  card: Question;
  refresh: () => void;
  retain: () => void;
  stale?: boolean;
}) {
  const t = useT15();
  const zh = useLocale().locale === 'zh';
  const [detail, setDetail] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const { scope } = useService();
  const commands = useCommands();
  const group = useId();
  const draftKey: DraftKey | null = scope ? {
    account: scope.account_id, domain: scope.data_domain, conversation: card.question_id,
    resource: JSON.stringify([card.work_id, card.generation, card.proposal_revision, card.options_hash]),
    version: card.question_version, kind: 'decision',
  } : null;
  const binding = JSON.stringify([card.generation, card.question_version, card.proposal_revision, card.options_hash]);
  const initial = (): LocalDraft => ({ binding, text: (draftKey && browserDrafts.read(draftKey)) ?? '' });
  const [draft, setDraft] = useState<LocalDraft>(initial);
  const [oldText, setOldText] = useState('');
  const [unsaved, setUnsaved] = useState(false);
  const changed = draft.binding !== binding;
  const current = changed ? initial() : draft;
  const held = changed ? draft.text || oldText : oldText;
  const commandKey = JSON.stringify(['decision', card.work_id, card.question_id, binding]);
  const inProgress = Object.entries(commands.attempts).find(([, { intent, phase }]) =>
    intent.operation === 'submitAnswer' && intent.parameters.id === card.question_id && (phase === 'retry' || phase === 'sending'));
  const originalKey = commands.attempts[commandKey] ? commandKey : inProgress?.[0];
  const attempt = originalKey ? commands.attempts[originalKey] : undefined;
  const receiptId = attempt?.phase === 'received' ? receiptResource(attempt.receiptUrl, '/api/v1/answers/') : undefined;
  const receipt = useScopedSnapshot('getAnswerReceipt', { receiptId }, parseAnswerReceipt, {
    enabled: !!receiptId, refetchInterval: 3000,
  });
  const observed = receipt.data?.data;
  const result = observed?.receipt_id === receiptId && observed?.question_id === card.question_id ? observed : undefined;
  const expired = card.expires_at !== null && (!(Date.parse(card.expires_at) > Date.now()));
  const open = card.status === 'open' && !expired;
  const resolved = result && ['deferred', 'clarification_required', 'rejected', 'stale'].includes(result.validity);
  const frozen = !!attempt && attempt.phase !== 'declined';
  const acceptOption = current.selected?.kind === 'option' ? current.selected.id : undefined;
  const prompts = card.custom_allowed ? (zh ? [reassess, clarify] : [
    'Reassess the source, suggest two options and wait for my approval.',
    'Identify missing information and ask me for clarification before proceeding.',
  ]).slice(0, Math.max(0, 2 - card.options.length)) : [];
  const answer: CardAnswer | undefined = current.selected?.kind === 'prompt' && prompts.includes(current.selected.text)
    ? { kind: 'custom', raw_text: current.selected.text }
    : current.selected?.kind === 'custom' && card.custom_allowed && current.text.trim()
    ? { kind: 'custom', raw_text: current.text }
    : acceptOption && card.options.some((option) => option.option_id === acceptOption)
      ? { kind: 'option', option_id: acceptOption } : undefined;
  const successor = result?.successor_question_id ?? card.successor_question_id;
  const option = card.options.find(candidate => candidate.option_id === card.recommended_option_id);
  const { original, translated } = useDecisionText(card, zh);
  const recommended = option ? optionLabel(option, zh) : zh ? '暂无明确推荐，请核对方案或要求重新研判。' : 'Review the choices or ask for reassessment.';
  const basis = (zh ? '依据当前任务和来源内容。' : 'Based on this task and its source.');

  function choose(next: LocalDraft['selected'], value = current.text, typing = false) {
    if (changed && draft.text) setOldText(draft.text);
    setDraft({ ...current, text: value, selected: next });
    if (typing && draftKey) {
      if (value) retain();
      setUnsaved(!browserDrafts.write(draftKey, value));
    }
  }
  return <article className="card t15-decision" data-testid={'decision-' + card.question_id}>
    <section className="decision-context" data-testid={'decision-context-' + card.question_id}>
      {card.summary && translated(card.summary, '') && <div className="decision-summary"><SafeMarkdown>{translated(card.summary, '')}</SafeMarkdown></div>}
      <dl>
        {card.title && original.includes(card.title) && translated(card.title, '') &&
          <><dt>决策事项</dt><dd>{translated(card.title, '')}</dd></>}
        <dt>{zh ? '来源文件' : 'Source file'}</dt><dd>{card.source_locator || (zh ? '未关联文件' : 'No file linked')}</dd>
        <dt>{zh ? '建议' : 'Recommendation'}</dt><dd>{card.recommendation ? translated(card.recommendation, recommended) : recommended}</dd>
        <dt>{zh ? '判断依据' : 'Basis'}</dt><dd>{card.basis_summary ? translated(card.basis_summary, '原始依据为外文，请展开核对。') : basis}</dd>
      </dl>
      {!!original.length && <details><summary>核对外文原始依据与选项</summary>
        {original.map((text, index) => <p key={index}>{text}</p>)}</details>}
    </section>
    {!open && <p role="status">{expired ? t.stale : t.closeQuestion}</p>}
    {open && !card.options.length && !prompts.length && <p role="status">{t.preparingOptions}</p>}
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!scope || !open || !answer || frozen || stale || current.selected?.kind === 'custom') return;
      commands.start(commandKey, { operation: 'submitAnswer', parameters: { id: card.question_id },
        command: { expected_revision: card.proposal_revision, payload: answerPayload(card, answer) } });
    }}>
      <fieldset disabled={!open || frozen}>
        <legend>{t.answerGroup}</legend>
        {card.options.slice(0, 2).map(entry => <label className="check-control" key={entry.option_id}>
          <input type="radio" name={group} value={entry.option_id} checked={acceptOption === entry.option_id}
            onChange={() => choose({ kind: 'option', id: entry.option_id })} /> {translated(entry.label, optionLabel(entry, zh))}
          {option === entry && <small>{zh ? '推荐' : 'Recommended'}</small>}
          {optionRisk(entry) && <span className="option-risk">{translated(optionRisk(entry)!, '请核对原始利弊')}</span>}
        </label>)}
        {prompts.map(prompt => <label className="check-control" key={prompt}>
          <input type="radio" name={group} checked={current.selected?.kind === 'prompt' && current.selected.text === prompt}
            onChange={() => choose({ kind: 'prompt', text: prompt })} /> {prompt}
        </label>)}
        {open && stale && <p role="status">{t.offline}</p>}
        {open && <button type="submit" className="primary" disabled={!answer || current.selected?.kind === 'custom' || frozen || stale}>{t.submit}</button>}
      </fieldset>
    </form>
    {open && card.options.length > 0 && <details open={detail} onToggle={(event) => setDetail(event.currentTarget.open)}>
      <summary>{t.showBasis}</summary>
      <ul>{card.options.map((option) => <li key={option.option_id}>
        <strong>{translated(option.label, optionLabel(option, zh))}</strong>
        {option.next_action && <p>{t.optionNextAction}: {translated(option.next_action, '请核对原始操作')}</p>}
        {option.difference && <p>{t.optionDifference}: {translated(option.difference, '请核对原始利弊')}</p>}
        {option.missing.length > 0 && <p>{t.optionMissing}: {option.missing.map(item => translated(item, '待补充资料')).join('、')}</p>}
      </li>)}</ul>
    </details>}
    {card.custom_allowed && <details open={customOpen} onToggle={(event) => setCustomOpen(event.currentTarget.open)}>
      <summary>{t.customLayer}</summary>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!scope || !open || !answer || current.selected?.kind !== 'custom' || answer.kind !== 'custom' || frozen || stale) return;
        commands.start(commandKey, { operation: 'submitAnswer', parameters: { id: card.question_id },
          command: { expected_revision: card.proposal_revision, payload: answerPayload(card, answer) } });
      }}>
        <label className="check-control">
          <input type="radio" name={group + '-custom'} checked={current.selected?.kind === 'custom'}
            onChange={() => choose({ kind: 'custom' })} /> {t.custom}
        </label>
        <textarea aria-label={t.custom} rows={4} value={current.text} disabled={!open || frozen}
          onChange={(event) => choose({ kind: 'custom' }, event.target.value, true)} />
        <button type="submit" className="primary" disabled={!open || !current.text.trim() || frozen || stale || current.selected?.kind !== 'custom'}>{t.submitCustom}</button>
      </form>
    </details>}
    {held && <label>{t.staleDraft}<textarea rows={3} readOnly value={held} /></label>}
    {unsaved && <p role="status">{t.draftUnsaved}</p>}
    {attempt?.phase === 'sending' && <p role="status">{t.received}</p>}
    {(attempt?.phase === 'retry' || attempt?.phase === 'declined') && <>
      <LocalizedError code={attempt.error.code} />
      {attempt.phase === 'retry' && originalKey && <button type="button" onClick={() => commands.retry(originalKey)}>{t.retryOriginal}</button>}
    </>}
    {attempt?.phase === 'received' && <section aria-label={t.receipt} data-testid={'answer-receipt-' + card.question_id}>
      {result ? <>
        <p role="status">{t[result.validity]}</p>
        {result.difference && <SafeMarkdown>{translated(result.difference, '请核对原始利弊')}</SafeMarkdown>}
        {result.missing.length > 0 && <ul>{result.missing.map((item, index) => <li key={index}>{translated(item, '待补充资料')}</li>)}</ul>}
        {resolved && open && originalKey && !successor && <button type="button" onClick={() => {
          commands.clear(originalKey); choose(undefined);
        }}>{t.showDecision}</button>}
      </> : <p role="status">{!receiptId || observed ? t.unexpectedReceipt : t.received}</p>}
      {receipt.error && <LocalizedError code={asClientError(receipt.error).code} />}
      {receiptId && !result && <button type="button" onClick={() => void receipt.refetch()}>{t.readReceipt}</button>}
    </section>}
    {successor && <Link to={decisionPath(successor, card.work_id)}>{t.viewSuccessor}</Link>}
    <Link to={'/work/' + encodeURIComponent(card.work_id)}>{t.viewWork} {card.work_id}</Link>
    {!frozen && <button type="button" onClick={refresh}>{t.showDecision}</button>}
  </article>;
}
