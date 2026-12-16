import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { asClientError, useScopedSnapshot, useService } from '../../api/query.js';
import { LocalizedError, SafeMarkdown } from '../../components/shared.js';
import { useLocale } from '../../i18n/LocaleProvider.js';
import { browserDrafts } from '../../state/browserDrafts.js';
import logo from '../../patrick.svg?inline';
import { useCommands } from '../work/CommandSession.js';
import { parseConsultation, receiptResource } from '../work/contracts.js';
import { useT15 } from '../work/messages.js';

type Turn = { question: string; answer: string; id: string };
const commandKey = 'chat.create';

export function ChatPage() {
  const { scope, callerId, accessGeneration } = useService();
  return scope && callerId && <Chat key={JSON.stringify([scope, callerId, accessGeneration])}
    account={scope.account_id} domain={scope.data_domain} caller={callerId} />;
}

function Chat({ account, domain, caller }: { account: string; domain: string; caller: string }) {
  const { locale } = useLocale();
  const chinese = locale === 'zh';
  const location = useLocation();
  const navigate = useNavigate();
  const [connected, setConnected] = useState(Boolean(location.state?.setupComplete));
  const { api, accessGeneration } = useService();
  const readiness = useQuery({
    queryKey: ['chat-readiness', account, domain, caller, accessGeneration], staleTime: 0, retry: false,
    queryFn: ({ signal }) => api.readSetupReadiness({ signal }),
  });
  const needsSetup = readiness.data?.needs_setup && !connected;
  const messages = useT15();
  const commands = useCommands();
  const draftKey = { account, domain, conversation: 'chat', resource: caller, version: 0, kind: 'consultation' } as const;
  const [draft, setDraft] = useState(() => browserDrafts.read(draftKey) ?? '');
  const [unsaved, setUnsaved] = useState(false);
  const [history, setHistory] = useState<Turn[]>([]);
  const composer = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!connected) return;
    void navigate('/', { replace: true, state: null });
    composer.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => setConnected(false), 4000);
    return () => window.clearTimeout(timer);
  }, [connected, navigate]);
  const end = useRef<HTMLDivElement>(null);
  const attempt = commands.attempts[commandKey];
  const request = attempt?.phase === 'received' ? receiptResource(attempt.receiptUrl, '/api/v1/consultations/') : undefined;
  const result = useScopedSnapshot('getConsultation', { id: request }, parseConsultation, {
    enabled: !!request, refetchInterval: 1200,
  });
  const observed = result.data?.data;
  const reply = observed && observed.request_id === request && observed.parent_work_id === null ? observed : undefined;
  const cancelKey = `chat.cancel:${request}`;
  const cancel = commands.attempts[cancelKey];
  const pending = !!attempt && attempt.phase !== 'declined';
  const terminal = reply && ['answered', 'failed', 'cancelled'].includes(reply.status);
  const finished = terminal && reply.status === 'answered' && reply.final_result?.text;
  function change(value: string) {
    setDraft(value);
    setUnsaved(!browserDrafts.write(draftKey, value));
  }
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [attempt?.phase, history.length, reply?.partial_text, reply?.status]);
  useEffect(() => {
    if (!terminal || !reply || !finished) return;
    setHistory((previous) => [...previous, { question: draft, answer: finished, id: reply.request_id }].slice(-30));
    change('');
    commands.clear(cancelKey);
    commands.clear(commandKey);
    composer.current?.focus({ preventScroll: true });
  }, [finished, request]);
  const label = chinese ? '给 PAtrick 发消息' : 'Message PAtrick';
  return <section className="chat-page" aria-label={chinese ? '工作台对话' : 'Workspace chat'}>
    {connected && <p className="connected-notice" role="status">{chinese ? '已保存连接，可以开始对话了。' : 'Connection saved. You can start chatting.'}</p>}
    {!history.length && !pending && <div className="chat-welcome">
      <img src={logo} width="72" height="72" alt="" />
      <h1>{chinese ? '今天想理清什么？' : 'What’s on your mind?'}</h1>
      <p>{needsSetup ? (chinese ? '可以先写下问题，连接模型后再发送。' : 'Draft a question, then connect a model to send it.')
        : (chinese ? '从工作资料中找答案，或一起推敲一个想法。' : 'Explore your work materials or think through an idea.')}</p>
    </div>}
    <div className="chat-transcript" role="log" aria-live="polite">
      {history.map((turn) => <article key={turn.id}>
        <p className="chat-question">{turn.question}</p>
        <strong className="chat-author"><img src={logo} width="26" height="26" alt="" />PAtrick</strong><SafeMarkdown>{turn.answer}</SafeMarkdown>
      </article>)}
      {pending && <p className="chat-question">{draft}</p>}
      {attempt?.phase === 'sending' && <p role="status">{chinese ? '正在发送…' : 'Sending…'}</p>}
      {attempt?.phase === 'received' && !result.error && <p role="status">
        {!request || (observed && !reply) ? messages.unexpectedReceipt : reply ? messages[reply.status] : messages.received}
      </p>}
      {reply?.partial_text && !terminal && <SafeMarkdown>{reply.partial_text}</SafeMarkdown>}
      {result.error && <LocalizedError code={asClientError(result.error).code} onRetry={() => void result.refetch()} />}
      {([commandKey, cancelKey]).map((key) => {
        const action = commands.attempts[key];
        return action && (action.phase === 'declined' || action.phase === 'retry') && <LocalizedError key={key}
          code={action.error.code} onRetry={action.phase === 'retry' ? () => commands.retry(key) : undefined} />;
      })}
      {reply && !terminal && <button type="button" disabled={!!cancel && cancel.phase !== 'declined'} onClick={() =>
        commands.start(cancelKey, { operation: 'cancelConsultation', parameters: { id: reply.request_id },
          command: { expected_revision: reply.result_version, payload: {} } })}>{messages.cancelConsultation}</button>}
      {terminal && !finished && <div className="actions">
        <button type="button" onClick={() => { commands.clear(cancelKey); commands.clear(commandKey); }}>
          {chinese ? '编辑后重试' : 'Edit and retry'}
        </button>
        <Link to="/settings/execution">{chinese ? '检查模型连接' : 'Check model connection'}</Link>
      </div>}
      <div ref={end} />
    </div>
    <form className="chat-composer" onSubmit={(event) => {
      event.preventDefault();
      if (pending || readiness.isPending) return;
      if (needsSetup) { void navigate('/setup'); return; }
      if (!draft.trim()) return;
      const context = history.slice(-3).map(({ question, answer }) => ({ question: question.slice(0, 1500), answer: answer.slice(0, 2500) }));
      const text = context.length ? JSON.stringify({ previous_turns: context, question: draft.trim() }) : draft.trim();
      commands.start(commandKey, { operation: 'createConsultation', parameters: {},
        command: { expected_revision: null, payload: { text, parent_work_id: null } } });
    }}>
      <textarea aria-label={label} placeholder={pending ? (chinese ? '等待回答…' : 'Waiting for a reply…') : label}
        ref={composer} rows={3} value={pending ? '' : draft} maxLength={8000} readOnly={pending}
        onChange={(event) => change(event.target.value)} onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }} />
      <div className="actions">
        <small>{chinese ? '只读咨询 · 追问携带最近 3 轮' : 'Read-only · Includes the last 3 turns'}</small>
        {history.length > 0 && <button type="button" disabled={pending} onClick={() => { setHistory([]); composer.current?.focus(); }}>
          {chinese ? '新对话' : 'New chat'}
        </button>}
        {needsSetup ? <button className="primary" type="submit" disabled={pending}>{chinese ? '连接 AI' : 'Connect AI'}</button>
          : <button className="primary chat-send" type="submit" disabled={pending || !draft.trim() || readiness.isPending}
            aria-label={chinese ? '发送消息' : 'Send message'}>↑</button>}
      </div>
    </form>
    {unsaved && <p role="status">{messages.draftUnsaved}</p>}
    <div className="chat-channels">
      <Link to="/settings/collection">{chinese ? '接入 GitHub 仓库' : 'Add GitHub source'}</Link>
      <Link to="/settings/interaction">{chinese ? '连接飞书' : 'Connect Feishu'}</Link>
      <Link to="/settings/operation">{chinese ? '选择交付仓库' : 'Choose delivery repository'}</Link>
    </div>
  </section>;
}
