import { Component, useState } from 'react';
import { Check, Copy, RotateCw, TriangleAlert } from 'lucide-react';
import { copyText, cx } from '../lib/util.js';
import { thisBuild, updateReady } from '../lib/update.js';

/** Catches a crash anywhere in the app and shows a way back, instead of a blank page. */
export class CrashGuard extends Component {
  state = { error: null, stack: '' };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    this.setState({ stack: info?.componentStack || '' });
    console.error(error);
  }

  render() {
    return this.state.error ? <CrashScreen error={this.state.error} stack={this.state.stack} /> : this.props.children;
  }
}

function CrashScreen({ error, stack }) {
  const [copied, setCopied] = useState(false);
  const message = error?.message || String(error);
  const details = [
    `${error?.name || 'Error'}: ${message}`,
    `Build ${thisBuild()}${updateReady() ? ' (a newer one is out)' : ''} · ${location.href} · ${new Date().toLocaleString()}`,
    error?.stack ? `\n${error.stack}` : '',
    stack ? `\nComponents:${stack}` : '',
  ].join('\n');
  const copy = async () => {
    try {
      await copyText(details);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };
  return (
    <div className="flex min-h-dvh items-center justify-center bg-bg p-6 font-sans text-ink">
      <div className="w-full max-w-[440px] rounded-2xl border border-line-strong bg-raised p-6 shadow-lg">
        <div className="flex items-center gap-2.5">
          <TriangleAlert size={18} className="shrink-0 text-warn" />
          <h1 className="text-[16px] font-medium">Something went wrong</h1>
        </div>
        <p className="mt-2 text-[13px] text-ink-2">{updateReady() ? 'Sprint Desk was updated. Reload to get the new version.' : 'Reload to pick up where you were.'}</p>
        <pre className="mt-3 max-h-[120px] overflow-auto rounded-lg bg-sunken px-3 py-2 font-mono text-[11.5px] whitespace-pre-wrap text-ink-3">{message}</pre>
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => location.reload()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-[13px] font-medium text-accent-ink hover:brightness-105"
          >
            <RotateCw size={14} /> Reload
          </button>
          <button
            type="button"
            onClick={copy}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-3 text-[13px] text-ink hover:border-ink-3"
          >
            {copied ? <Check size={14} className="text-ok" /> : <Copy size={14} />}
            {/* Both labels take the same space, so the button keeps its width while it says Copied. */}
            <span className="grid">
              <span className={cx('col-start-1 row-start-1', copied && 'invisible')}>Copy details</span>
              <span className={cx('col-start-1 row-start-1', !copied && 'invisible')}>Copied</span>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
