import { useEffect, useState } from 'react';
import { api, errorMessage } from './api';
import { Notice } from './forms';

type Artifact = { name: string; sha256: string; size: number };
type Release = { version: string; versionCode: number; artifacts: Artifact[] };
const newer = (available: string, installed: string) => {
  const current = installed.split('.').map(Number);
  const latest = available.split('.').map(Number);
  const index = latest.findIndex((part, position) => part !== current[position]);
  return index >= 0 && (latest[index] ?? 0) > (current[index] ?? 0);
};
async function availableRelease(signal?: AbortSignal) {
  const android = window.Capacitor?.Plugins.StageDevice;
  const desktop = window.stageDesktop;
  if (!android && !desktop) return undefined;
  const { release } = await api<{ release: Release | null }>('/releases/latest', signal ? { signal } : {});
  const supported = release && (android
    ? release.versionCode > (await android.capabilities()).versionCode
    : newer(release.version, await desktop?.version() ?? '0.1.0'));
  const artifact = supported && release.artifacts.find((item) => item.name === (android ? 'StageInventory-Android.apk' : 'StageInventory-Setup.exe'));
  return artifact && release ? { release, artifact } : undefined;
}

export function useUpdateCheck(userId?: string) {
  const [version, setVersion] = useState<string>();
  useEffect(() => {
    if (!userId) { setVersion(undefined); return; }
    const controller = new AbortController();
    const check = () => {
      void availableRelease(controller.signal).then((result) => {
        if (!controller.signal.aborted) setVersion(result?.release.version);
      }).catch(() => undefined);
    };
    check();
    const timer = setInterval(check, 3_600_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [userId]);
  return version;
}

export function ReleaseSettings() {
  const [entry, setEntry] = useState<{ release: Release; artifact: Artifact }>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [active, setActive] = useState(false);
  const android = window.Capacitor?.Plugins.StageDevice;
  const desktop = window.stageDesktop;
  if (!android && !desktop) return null;

  async function check() {
    const update = await availableRelease();
    setEntry(update);
    if (!update) setStatus('Der Server stellt zurzeit kein neueres Update bereit.');
  }

  async function run(action: () => Promise<void>) {
    setActive(true);
    setError('');
    setStatus('');
    try { await action(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : errorMessage(issue)); }
    finally { setActive(false); }
  }

  return <section className="panel"><h2>App-Updates</h2>
    {status && <Notice>{status}</Notice>}
    {error && <Notice error>{error}</Notice>}
    <button className="button secondary" disabled={active} onClick={() => void run(check)}>Nach Updates suchen</button>
    {entry && <div className="release-download">
      <p>Version {entry.release.version} ist verfügbar.</p>
      {android ? <button className="button primary" disabled={active} onClick={() => void run(() => android.installUpdate({
        sha256: entry.artifact.sha256, size: entry.artifact.size, versionCode: entry.release.versionCode,
      }))}>Herunterladen und Installation öffnen</button>
        : <a className="button primary" download={entry.artifact.name} href={`/api/v1/releases/files/${entry.artifact.name}`}>Windows-Installer herunterladen</a>}
      <small>SHA-256 <code>{entry.artifact.sha256}</code></small>
    </div>}
  </section>;
}
