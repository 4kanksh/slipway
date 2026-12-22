import { useState } from 'react';
import { seconds, type Deployment } from './api';
import { buildTimes } from './buildTimes';

const BUILD = '#1d6fa5';
const OTHER = '#d97706';

const Key = ({ color, children }: { color: string; children: string }) => (
  <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: color }} />{children}</span>
);

export function BuildTimeChart({ deployments }: { deployments: Deployment[] }) {
  const times = buildTimes(deployments);
  const [active, setActive] = useState<string | null>(null);
  const max = Math.max(1, ...times.map((t) => t.totalMs));
  // With nothing pointed at, the line above the bars describes the newest deployment.
  const shown = times.find((t) => t.id === active) ?? times.at(-1);
  return (
    <section className="panel p-5">
      <h2 className="font-semibold">Time to go live</h2>
      {!shown ? <p className="mt-2 text-sm text-muted">Successful deployments will appear here.</p> : (
        <>
          <p className="mt-1 text-sm text-muted tabular-nums" aria-live="polite">
            <span className="font-mono">{shown.label}</span>: {seconds(shown.totalMs)} total, {seconds(shown.buildMs)} building
          </p>
          <ul className="mt-4 flex h-24 gap-1 border-b border-line" onMouseLeave={() => setActive(null)}>
            {times.map((t) => (
              <li key={t.id} className="h-full max-w-6 flex-1">
                {/* The whole column reacts, so short bars are still easy to point at. */}
                <button type="button" className={`flex h-full w-full flex-col justify-end gap-0.5 ${active && active !== t.id ? 'opacity-50' : ''}`}
                  aria-label={`${t.label}: ${seconds(t.totalMs)} total, ${seconds(t.buildMs)} building`}
                  onMouseEnter={() => setActive(t.id)} onFocus={() => setActive(t.id)} onBlur={() => setActive(null)}>
                  <span className="block w-full rounded-t" style={{ background: OTHER, height: `${(t.otherMs / max) * 100}%` }} />
                  <span className="block w-full" style={{ background: BUILD, height: `${(t.buildMs / max) * 100}%`, minHeight: 2 }} />
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            <Key color={BUILD}>Building</Key><Key color={OTHER}>Download, start and checks</Key>
          </div>
        </>
      )}
    </section>
  );
}
