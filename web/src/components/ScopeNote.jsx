import { createContext, useContext } from 'react';
import { Lock } from 'lucide-react';
import { NEEDS_SCOPE } from '../lib/api.js';
import { cx } from '../lib/util.js';

/** Set by Settings: opens one of its tabs, so a greyed-out setting can lead to the token's scopes. */
export const SettingsNav = createContext(null);

/** Why a setting is greyed out: the scope the token lacks (or children, said another way), and a way to the token's scopes. */
export function ScopeNote({ scope, className, children }) {
  const go = useContext(SettingsNav);
  return (
    <p className={cx('flex items-baseline gap-1.5 text-[12px] text-ink-3', className)}>
      <span className="flex h-[1lh] shrink-0 items-center self-start">
        <Lock size={11} />
      </span>
      <span>
        {children || NEEDS_SCOPE[scope]}{' '}
        {go && (
          <button type="button" onClick={() => go('connection')} className="font-medium text-accent-text hover:underline">
            See token scopes
          </button>
        )}
      </span>
    </p>
  );
}
