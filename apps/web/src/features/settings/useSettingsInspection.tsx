import { useState } from 'react';
import type { WriteResponse } from '../../api/client.js';
import { asClientError, useService } from '../../api/query.js';

export function useSettingsInspection() {
  const { api } = useService();
  const [records, setRecords] = useState<WriteResponse<'inspectSettings'>['data']['records']>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      const { data } = await api.submit('inspectSettings', {}, {
        client_request_id: crypto.randomUUID(), expected_revision: null, payload: {},
      });
      setRecords(data.records);
    } catch (cause) {
      setError(asClientError(cause).code);
    } finally {
      setBusy(false);
    }
  }

  return { records, busy, error, run };
}
