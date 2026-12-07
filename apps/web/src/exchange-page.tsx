import { useState } from 'react';
import { FileSpreadsheet, Upload } from 'lucide-react';
import { api, apiRaw, RequestError } from './api';
import { ActionForm, field, Notice } from './forms';

interface Preview {
  rows: { line: number; name: string; type: string | null; error: string | null }[];
  token: string | null;
}

export function ExchangePage({ root, writable, query, onChange }: { root: string; writable: boolean; query: string; onChange: () => Promise<void> }) {
  const [preview, setPreview] = useState<{ csv: string; delimiter: string; operation: string; data: Preview }>();
  const [notice, setNotice] = useState('');
  return <div className="settings-grid">
    {writable && <section className="panel"><h2><Upload size={19} /> CSV importieren</h2>
      <p className="muted">UTF-8-Datei mit den Spalten „Bezeichnung“ und „Typ“. Beim Import entstehen neue Inventarnummern.</p>
      <ActionForm compact label="Importvorschau prüfen" onAction={async (form) => {
        const input = form.get('file');
        if (!(input instanceof File) || !input.size || input.size > 900000) {
          throw new RequestError(400, 'CSV_FILE', 'Wähle eine UTF-8-CSV-Datei bis 900 KB.', null, null);
        }
        let csv: string;
        try {
          csv = new TextDecoder('utf-8', { fatal: true }).decode(await input.arrayBuffer());
        } catch {
          throw new RequestError(400, 'CSV_ENCODING', 'Die Datei ist nicht als UTF-8 codiert.', null, null);
        }
        const delimiter = field(form, 'delimiter') === 'tab' ? '\t' : field(form, 'delimiter');
        const response = await api<Preview>(`${root}/import/preview`, { method: 'POST', body: { csv, delimiter } });
        setPreview({ csv, delimiter, data: response, operation: crypto.randomUUID() });
      }}>
        <label>CSV-Datei<input type="file" name="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" required onChange={() => setPreview(undefined)} /></label>
        <label>Trennzeichen<select name="delimiter" defaultValue=";" onChange={() => setPreview(undefined)}>
          <option value=";">Semikolon</option><option value=",">Komma</option><option value="tab">Tabulator</option>
        </select></label>
      </ActionForm>
      {notice && <Notice>{notice}</Notice>}
      {preview && <div className="table-scroll"><table className="content-table">
        <thead><tr><th>Zeile</th><th>Bezeichnung</th><th>Prüfung</th></tr></thead>
        <tbody>{preview.data.rows.map((row) => <tr key={row.line}>
          <td>{row.line}</td><td>{row.name}</td><td>{row.error ?? 'Bereit'}</td>
        </tr>)}</tbody>
      </table></div>}
      {preview?.data.token && <ActionForm compact label={`${preview.data.rows.length} Gegenstände importieren`} onAction={async () => {
        const { csv, delimiter, data, operation } = preview;
        const result = await api<{ count: number }>(`${root}/import/commit`, {
          method: 'POST', operationId: operation, body: { csv, delimiter, token: data.token },
        });
        setPreview(undefined);
        setNotice(`${result.count} Gegenstände importiert.`);
        await onChange();
      }}><p>Bestätige die angezeigte Importvorschau.</p></ActionForm>}
    </section>}
    <section className="panel"><h2><FileSpreadsheet size={19} /> Inventar exportieren</h2>
      <ActionForm compact label="Export herunterladen" onAction={async (form) => {
        const format = field(form, 'format');
        const response = await apiRaw(`${root}/export`, { method: 'POST', body: {
          format, includeArchive: form.has('archive'), ...(form.has('filtered') && query.trim() && { q: query.trim() }),
        } });
        const link = document.createElement('a');
        const url = URL.createObjectURL(await response.blob());
        link.href = url;
        link.download = `stage-inventar.${format}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}>
        <label>Format<select name="format"><option value="csv">CSV (UTF-8)</option><option value="xlsx">Excel (XLSX)</option></select></label>
        <label className="checkbox"><input type="checkbox" name="archive" /> Archiv einschließen</label>
        {query.trim() && <label className="checkbox"><input type="checkbox" name="filtered" defaultChecked /> Suchbegriff anwenden</label>}
      </ActionForm>
    </section>
  </div>;
}
