'use client';
/** Shown instead of Next's blank "Application error" screen. A deploy while a tab was open (stale chunk) is fixed by a reload. */
import { useEffect } from 'react';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const stale = /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported|Unexpected token '<'/i.test(error?.message ?? '');
  useEffect(() => {
    console.error(error);
    // a new version was deployed while this tab was open: load it once automatically
    if (stale && !sessionStorage.getItem('psm-reloaded')) { sessionStorage.setItem('psm-reloaded', '1'); window.location.reload(); }
  }, [error, stale]);
  return (
    <div className="boot" style={{ padding: 24 }}>
      <div className="panel pad" style={{ maxWidth: 460, textAlign: 'center' }}>
        <h2 style={{ marginTop: 0 }}>{stale ? 'A new version is available' : 'Something went wrong on this page'}</h2>
        <p className="muted">{stale ? 'This tab was open while the portal was updated. Reload to continue.' : 'Your data is safe. Try again, or reload the page.'}</p>
        {!stale && error?.message && <p className="small code" style={{ display: 'block', textAlign: 'left' }}>{error.message.slice(0, 240)}</p>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
          <button className="btn" onClick={() => window.location.reload()}>Reload</button>
          {!stale && <button className="btn ghost" onClick={() => reset()}>Try again</button>}
        </div>
      </div>
    </div>
  );
}
