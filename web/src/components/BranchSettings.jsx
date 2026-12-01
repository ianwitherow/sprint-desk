import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ExternalLink, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { api, useSaveConfig } from '../lib/api.js';
import { branchName, cx } from '../lib/util.js';
import { Button, IconButton, Tip, Truncate } from './ui.jsx';
import { Picker } from './Picker.jsx';

const PRESETS = ['{type}/{id}-{slug}', '{Type}/{folder}/{id}_{slug}'];
const pick = (c) => ({
  branchFormat: c.branchFormat || PRESETS[0],
  branchSeparator: c.branchSeparator || '-',
  branchCase: c.branchCase || 'lower',
  branchFolder: c.branchFolder || '',
  branchRules: c.branchRules || [],
  branchGuidelines: c.branchGuidelines || '',
  branchWiki: c.branchWiki || null,
});
const FALLBACK_SAMPLES = [
  { id: 12345, title: 'Add truncate option to DataTable', type: 'User Story', ancestors: [{ type: 'Feature', title: 'Shared components' }] },
  { id: 12346, title: 'Update to dotnet 9', type: 'User Story', ancestors: [{ type: 'Feature', title: 'Project Maintenance' }] },
];
const inputCls = 'h-8 min-w-0 rounded-lg border bg-panel px-2.5 font-mono text-[12.5px] outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-accent-text';

function validPattern(p) {
  try {
    new RegExp(p, 'i');
    return true;
  } catch {
    return false;
  }
}

export function Segmented({ label, value, options, onChange }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-line bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={cx(
            'inline-flex h-7 items-center rounded-md px-3 text-[12.5px] font-medium transition-colors',
            value === o.id ? 'bg-raised text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Code({ children }) {
  return <code className="font-mono">{children}</code>;
}

function WikiPicker({ value, onChange }) {
  const pages = useQuery({ queryKey: ['wiki-pages'], queryFn: () => api('/api/wiki/pages'), staleTime: 10 * 60 * 1000 });
  const [link, setLink] = useState('');
  const groups = useMemo(() => {
    const byWiki = new Map();
    for (const p of pages.data || []) {
      if (!byWiki.has(p.wiki)) byWiki.set(p.wiki, []);
      byWiki.get(p.wiki).push({ value: `${p.wiki}::${p.path}`, label: p.path.split('/').pop(), hint: p.path.split('/').slice(1, -1).join(' / '), keywords: [p.path], page: p });
    }
    return [...byWiki].map(([heading, items]) => ({ heading, items }));
  }, [pages.data]);

  const usePasted = async () => {
    const url = link.trim();
    if (!url) return;
    try {
      const page = await api(`/api/wiki/page?ref=${encodeURIComponent(JSON.stringify({ url }))}`);
      onChange({ wiki: page.wiki, path: page.path, id: page.id, url: page.url || url });
      setLink('');
    } catch (e) {
      toast.error('Could not read that wiki page', { description: e.message });
    }
  };

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-line bg-panel px-3 py-2">
        <BookOpen size={15} className="shrink-0 text-ink-3" />
        <div className="min-w-0 flex-1">
          <Truncate as="div" className="text-[13px] text-ink">{value.path.split('/').pop()}</Truncate>
          <Truncate as="div" className="text-[11.5px] text-ink-3">
            {value.wiki} {value.path}
          </Truncate>
        </div>
        {value.url && (
<Tip content="Open in Azure DevOps" icon>
          <a href={value.url} target="_blank" rel="noreferrer" className="text-ink-3 hover:text-ink">
            <ExternalLink size={14} />
          </a>
          </Tip>
        )}
        <IconButton label="Remove wiki page" onClick={() => onChange(null)}>
          <X size={15} />
        </IconButton>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Picker
        value=""
        groups={groups}
        width={460}
        placeholder={pages.isLoading ? 'Loading wiki pages...' : 'Search wiki pages...'}
        trigger={<span className="text-ink-3">{pages.isError ? 'Wiki pages unavailable' : 'Choose a wiki page'}</span>}
        triggerClassName="w-[220px]"
        onSelect={(v) => {
          const item = groups.flatMap((g) => g.items).find((i) => i.value === v);
          if (item) onChange({ wiki: item.page.wiki, path: item.page.path, id: null, url: item.page.url });
        }}
      />
      <span className="text-[12px] text-ink-3">or</span>
      <input
        aria-label="Wiki page link"
        value={link}
        onChange={(e) => setLink(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), usePasted())}
        onBlur={usePasted}
        placeholder="paste a wiki link"
        spellCheck={false}
        className={cx(inputCls, 'flex-1 border-line-strong')}
      />
    </div>
  );
}

export function BranchSettings({ config, sampleItems = [] }) {
  const [b, setB] = useState(() => pick(config));
  const save = useSaveConfig();
  const latest = useRef(b);
  latest.current = b;
  const saved = useRef(JSON.stringify(pick(config)));

  const flush = () => {
    const next = { ...latest.current, branchFormat: latest.current.branchFormat.trim() || PRESETS[0], branchFolder: latest.current.branchFolder.trim() };
    next.branchRules = next.branchRules.filter((r) => r.pattern.trim());
    const json = JSON.stringify(next);
    if (json === saved.current) return;
    saved.current = json;
    save.mutate(next);
  };
  // Save shortly after edits stop, and once more when Settings closes.
  useEffect(() => {
    const t = setTimeout(flush, 600);
    return () => clearTimeout(t);
  }, [b]);
  useEffect(() => flush, []);

  const set = (patch) => setB((cur) => ({ ...cur, ...patch }));
  const setRule = (i, patch) => set({ branchRules: b.branchRules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const usesFolder = /\{folder\}/i.test(b.branchFormat);
  const samples = sampleItems.length ? sampleItems : FALLBACK_SAMPLES;

  return (
    <div className="space-y-3">
      <input
        id="branch-format"
        aria-label="Branch name format"
        value={b.branchFormat}
        onChange={(e) => set({ branchFormat: e.target.value })}
        spellCheck={false}
        className="h-9 w-full rounded-lg border border-line-strong bg-panel px-3 font-mono text-[13px] outline-none focus:border-accent-text"
      />
      <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3">
        Presets:
        {PRESETS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => set({ branchFormat: p, branchSeparator: p.includes('_') ? '_' : b.branchSeparator })}
            className="rounded-md border border-line px-2 py-0.5 font-mono text-[11.5px] text-ink-2 hover:border-line-strong hover:text-ink"
          >
            {p}
          </button>
        ))}
      </div>
      <p className="text-[12px] leading-relaxed text-ink-3">
        Tokens: <Code>{'{type}'}</Code> (feature or bugfix), <Code>{'{id}'}</Code>, <Code>{'{slug}'}</Code> (the title), <Code>{'{folder}'}</Code> (from the folder rules below). The
        token's casing sets the output: <Code>{'{type}'}</Code> feature, <Code>{'{Type}'}</Code> Feature, <Code>{'{TYPE}'}</Code> FEATURE.
      </p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12.5px] text-ink-2">
        <div className="flex items-center gap-2">
          Words
          <Segmented label="Word separator" value={b.branchSeparator} onChange={(v) => set({ branchSeparator: v })} options={[{ id: '-', label: 'dash-es' }, { id: '_', label: 'under_scores' }]} />
        </div>
        <div className="flex items-center gap-2">
          Case
          <Segmented label="Title case" value={b.branchCase} onChange={(v) => set({ branchCase: v })} options={[{ id: 'lower', label: 'lowercase' }, { id: 'keep', label: 'As titled' }]} />
        </div>
      </div>

      {usesFolder ? (
        <div className="space-y-2 rounded-xl border border-line p-3">
          <div className="text-[12.5px] font-medium text-ink">Folder rules</div>
          <p className="text-[12px] leading-relaxed text-ink-3">
            The first rule whose pattern matches the item's title, or a parent's, sets <Code>{'{folder}'}</Code>. Patterns are regular expressions (case-insensitive); use{' '}
            <Code>$1</Code> for a captured group. The matched text is left out of the slug.
          </p>
          {b.branchRules.map((r, i) => {
            const ok = validPattern(r.pattern);
            return (
              <div key={i} className="flex items-center gap-2">
                <input
                  aria-label={`Rule ${i + 1} pattern`}
                  value={r.pattern}
                  onChange={(e) => setRule(i, { pattern: e.target.value })}
                  placeholder="Form\s*(\d+)"
                  spellCheck={false}
                  title={ok ? undefined : 'Not a valid regular expression'}
                  className={cx(inputCls, 'flex-[3]', ok ? 'border-line-strong' : 'border-danger')}
                />
                <span className="text-ink-3">→</span>
                <input
                  aria-label={`Rule ${i + 1} folder`}
                  value={r.folder}
                  onChange={(e) => setRule(i, { folder: e.target.value })}
                  placeholder="Form$1"
                  spellCheck={false}
                  className={cx(inputCls, 'flex-[2] border-line-strong')}
                />
                <IconButton label="Remove rule" onClick={() => set({ branchRules: b.branchRules.filter((_, j) => j !== i) })}>
                  <X size={15} />
                </IconButton>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => set({ branchRules: [...b.branchRules, { pattern: '', folder: '' }] })}>
              <Plus size={14} /> Add rule
            </Button>
            <label className="ml-auto flex min-w-[240px] flex-1 items-center gap-2 text-[12.5px] text-ink-2">
              <span className="shrink-0">Otherwise</span>
              <input
                aria-label="Fallback folder"
                value={b.branchFolder}
                onChange={(e) => set({ branchFolder: e.target.value })}
                placeholder="no folder"
                spellCheck={false}
                className={cx(inputCls, 'flex-1 border-line-strong')}
              />
            </label>
          </div>
        </div>
      ) : (
        <p className="text-[12px] text-ink-3">
          Add <Code>{'{folder}'}</Code> to the format to group branches into folders by rules.
        </p>
      )}

      <div className="space-y-1.5 rounded-lg bg-sunken px-3 py-2.5">
        {samples.slice(0, 4).map((x) => (
          <div key={x.id} className="min-w-0">
            <Truncate as="div" className="text-[11px] text-ink-3">
              #{x.id} {x.title}
            </Truncate>
            <Truncate as="div" className="font-mono text-[12px] text-ink">{branchName(b, x)}</Truncate>
          </div>
        ))}
      </div>

      <div className="space-y-2 pt-2">
        <div className="text-[12.5px] font-medium text-ink">Guidelines for Claude</div>
        <p className="text-[12px] leading-relaxed text-ink-3">
          Claude's <Code>branch_name</Code> tool reads these, along with the repo's current branches, before naming a branch. Your text takes priority over the wiki page.
        </p>
        <WikiPicker value={b.branchWiki} onChange={(branchWiki) => set({ branchWiki })} />
        <textarea
          aria-label="Branch guidelines for Claude"
          value={b.branchGuidelines}
          onChange={(e) => set({ branchGuidelines: e.target.value })}
          rows={4}
          placeholder={'e.g. Work on an area goes under its name (Checkout, Billing). Other new features go under Shared; upgrades and cleanup under Maintenance.'}
          className="w-full resize-y rounded-lg border border-line-strong bg-panel px-3 py-2 text-[13px] leading-relaxed outline-none placeholder:text-ink-3 focus:border-accent-text"
        />
      </div>
    </div>
  );
}
