import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { SetupStatusDto } from '../api/client.js';
import { useService } from '../api/query.js';
import { useLocale } from '../i18n/LocaleProvider.js';
import './setup.css';

const COPY = {
  zh: {
    title: '尚未配置 AI 执行模型',
    desc: '本地资料已可使用。连接模型后可以对话和自动研判。',
    configureBtn: '连接 AI',
    dismissBtn: '暂不提示',
  },
  en: {
    title: 'AI Model Not Configured Yet',
    desc: 'Your local Markdown workspace is ready. Connect an API key or local CLI whenever you want AI judgment and chat.',
    configureBtn: 'Connect AI',
    dismissBtn: 'Dismiss',
  },
} as const;

export function SetupOnboardingBanner({ initialStatus }: { initialStatus?: SetupStatusDto }) {
  const { locale } = useLocale();
  const copy = COPY[locale];
  const { pathname } = useLocation();
  const service = useService() as { api?: ReturnType<typeof useService>['api']; scope?: unknown } | null;
  const api = service?.api;

  const [status, setStatus] = useState<Pick<SetupStatusDto, 'needs_setup' | 'dismissed'> | null>(initialStatus ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!api || typeof api.readSetupReadiness !== 'function') return;
    let active = true;
    void api.readSetupReadiness()
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch(() => {
        // Non-blocking banner degrades silently if endpoint is unavailable.
      });
    return () => {
      active = false;
    };
  }, [api, pathname]);

  if (!status || !status.needs_setup || status.dismissed || pathname === '/setup') {
    return null;
  }

  async function handleDismiss() {
    if (!api || typeof api.dismissSetup !== 'function') return;
    try {
      const next = await api.dismissSetup();
      setStatus(next);
    } catch {
      setFailed(true);
    }
  }

  return (
    <div className="setup-onboarding-banner" role="region" data-testid="setup-onboarding-banner">
      <div>
        <strong>{copy.title}</strong>
        <div>{copy.desc}</div>
        {failed && <p role="alert">{locale === 'zh' ? '未能保存偏好，请重试。' : 'Could not save this preference. Try again.'}</p>}
      </div>
      <div className="actions">
        <Link className="primary" to="/setup">{copy.configureBtn}</Link>
        {api && typeof api.dismissSetup === 'function' && (
          <button type="button" onClick={() => void handleDismiss()}>{copy.dismissBtn}</button>
        )}
      </div>
    </div>
  );
}
