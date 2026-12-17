import { useEffect, useRef, useState } from 'react';
import { useService } from '../../api/query.js';
import { useLocale } from '../../i18n/LocaleProvider.js';

export function ChooseDirectory({ disabled, onChoose }: { disabled: boolean; onChoose: (path: string) => void }) {
  const { api } = useService();
  const { locale } = useLocale();
  const chinese = locale === 'zh';
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => request.current?.abort(), []);
  async function choose() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailed(false);
    try {
      const result = await api.chooseDirectory({ signal: controller.signal });
      if (result.directory && !controller.signal.aborted) onChoose(result.directory);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      request.current = null;
      setBusy(false);
    }
  }
  return <span className="directory-chooser">
    <button type="button" disabled={disabled || busy} onClick={() => void choose()}>
      {busy ? (chinese ? '选择中…' : 'Choosing…') : (chinese ? '选择目录' : 'Choose folder')}
    </button>
    {failed && <small role="alert">{chinese ? '无法打开选择器，请直接填写完整路径。' : 'Picker unavailable. Enter the full path.'}</small>}
  </span>;
}
