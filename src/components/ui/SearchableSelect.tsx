import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchableSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  keywords?: string;
  group?: string;
  disabled?: boolean;
}

export interface SearchableSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SearchableSelectOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  ariaLabel?: string;
  className?: string;
  compact?: boolean;
  disabled?: boolean;
  required?: boolean;
  clearable?: boolean;
  clearValue?: string;
  allowCustom?: boolean;
  customLabel?: (query: string) => string;
  minDropdownWidth?: number;
  maxVisibleOptions?: number;
}

const DEFAULT_MAX_VISIBLE = 100;

export function SearchableSelect({
  id,
  value,
  onChange,
  options,
  placeholder = 'Select...',
  searchPlaceholder = 'Search...',
  emptyMessage = 'No results found',
  ariaLabel,
  className = '',
  compact = false,
  disabled = false,
  clearable = false,
  clearValue = '',
  allowCustom = false,
  customLabel,
  minDropdownWidth = 200,
  maxVisibleOptions = DEFAULT_MAX_VISIBLE,
}: SearchableSelectProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const generatedId = useRef(`ss-${Math.random().toString(36).slice(2, 9)}`).current;
  const controlId = id || generatedId;
  const listId = `${controlId}-listbox`;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [dropdownRect, setDropdownRect] = useState<{
    top: number;
    left: number;
    width: number;
    flipUp: boolean;
  } | null>(null);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return {
        items: options.slice(0, maxVisibleOptions),
        truncated: options.length > maxVisibleOptions,
        total: options.length,
      };
    }
    const qDigits = q.replace(/\D/g, '');
    const scored: { opt: SearchableSelectOption; rank: number; origIdx: number }[] = [];

    for (let i = 0; i < options.length; i++) {
      const opt = options[i];
      const labelL = opt.label.toLowerCase();
      const subL = (opt.sublabel || '').toLowerCase();
      const kwL = (opt.keywords || '').toLowerCase();
      const valL = opt.value.toLowerCase();
      const digitsAll = qDigits.length >= 2 ? `${opt.label} ${opt.sublabel || ''} ${opt.keywords || ''}`.replace(/\D/g, '') : '';

      if (labelL === q || valL === q) {
        scored.push({ opt, rank: 0, origIdx: i });
      } else if (labelL.startsWith(q) || kwL.startsWith(q)) {
        scored.push({ opt, rank: 1, origIdx: i });
      } else if (labelL.includes(q) || kwL.includes(q)) {
        scored.push({ opt, rank: 2, origIdx: i });
      } else if (subL.includes(q) || valL.includes(q) || (qDigits.length >= 2 && digitsAll.includes(qDigits))) {
        scored.push({ opt, rank: 3, origIdx: i });
      }
    }

    scored.sort((a, b) => a.rank - b.rank || a.origIdx - b.origIdx);
    const items = scored.slice(0, maxVisibleOptions).map((s) => s.opt);
    return {
      items,
      truncated: scored.length > maxVisibleOptions,
      total: scored.length,
    };
  }, [options, query, maxVisibleOptions]);

  const showCustomOption = useMemo(() => {
    if (!allowCustom) return false;
    const trimmed = query.trim();
    if (!trimmed) return false;
    return !options.some((o) => o.value.toLowerCase() === trimmed.toLowerCase() || o.label.toLowerCase() === trimmed.toLowerCase());
  }, [allowCustom, options, query]);

  const panelMounted = open && dropdownRect !== null;

  useEffect(() => {
    if (!panelMounted) return;
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [panelMounted]);

  useEffect(() => {
    if (!open) return;
    if (filtered.items.length === 0) {
      setActiveIdx(showCustomOption ? 0 : -1);
    } else if (activeIdx < 0 || activeIdx >= filtered.items.length) {
      const firstEnabled = filtered.items.findIndex((o) => !o.disabled);
      setActiveIdx(firstEnabled >= 0 ? firstEnabled : 0);
    }
  }, [open, filtered.items, activeIdx, showCustomOption]);

  useEffect(() => {
    if (!open || activeIdx < 0) return;
    optionRefs.current[activeIdx]?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIdx]);

  useEffect(() => {
    if (!open) return;
    function updatePosition() {
      const el = triggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const desiredW = Math.max(r.width, minDropdownWidth);
      const width = Math.min(desiredW, vw - 16);
      const left = Math.max(8, Math.min(r.left, vw - width - 8));
      const spaceBelow = vh - r.bottom;
      const flipUp = spaceBelow < 260 && r.top > 260;
      setDropdownRect({
        top: flipUp ? r.top - 4 : r.bottom + 4,
        left,
        width,
        flipUp,
      });
    }
    updatePosition();
    function handleScroll(e: Event) {
      if (panelRef.current && e.target instanceof Node && panelRef.current.contains(e.target)) {
        return;
      }
      updatePosition();
    }
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open, minDropdownWidth]);

  useEffect(() => {
    if (!open) return;
    function handleMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      if (containerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      closeDropdown(false);
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDropdown(true);
      }
    }
    document.addEventListener('mousedown', handleMouseDown);
    const panelEl = panelRef.current;
    const inputEl = searchInputRef.current;
    panelEl?.addEventListener('keydown', handleEscape);
    inputEl?.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      panelEl?.removeEventListener('keydown', handleEscape);
      inputEl?.removeEventListener('keydown', handleEscape);
    };
  }, [open, panelMounted]);

  function openDropdown() {
    if (disabled) return;
    setQuery('');
    const currentIdx = options.findIndex((o) => o.value === value && !o.disabled);
    setActiveIdx(currentIdx >= 0 && currentIdx < maxVisibleOptions ? currentIdx : 0);
    setOpen(true);
  }

  function closeDropdown(restoreFocus = false) {
    setOpen(false);
    setQuery('');
    setDropdownRect(null);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }

  function handleSelect(nextValue: string) {
    onChange(nextValue);
    closeDropdown(true);
  }

  function handleTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openDropdown();
    }
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const count = filtered.items.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (count > 0) {
        let next = (activeIdx + 1) % count;
        let guard = 0;
        while (filtered.items[next]?.disabled && guard < count) {
          next = (next + 1) % count;
          guard++;
        }
        setActiveIdx(next);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (count > 0) {
        let prev = activeIdx <= 0 ? count - 1 : activeIdx - 1;
        let guard = 0;
        while (filtered.items[prev]?.disabled && guard < count) {
          prev = prev <= 0 ? count - 1 : prev - 1;
          guard++;
        }
        setActiveIdx(prev);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIdx >= 0 && filtered.items[activeIdx] && !filtered.items[activeIdx].disabled) {
        handleSelect(filtered.items[activeIdx].value);
      } else if (showCustomOption && query.trim()) {
        handleSelect(query.trim());
      }
    } else if (e.key === 'Tab') {
      closeDropdown(false);
    }
  }

  const displayText = selectedOption
    ? selectedOption.label
    : allowCustom && value.trim()
      ? value
      : placeholder;

  const isPlaceholder = !selectedOption && !(allowCustom && value.trim());
  const canClear = clearable && !disabled && value !== clearValue && value !== '';

  const groupedRender = useMemo(() => {
    const hasGroups = filtered.items.some((o) => Boolean(o.group));
    if (!hasGroups) {
      return [{ group: null as string | null, entries: filtered.items.map((opt, idx) => ({ opt, idx })) }];
    }
    const groups: Array<{ group: string | null; entries: Array<{ opt: SearchableSelectOption; idx: number }> }> = [];
    const indexByName = new Map<string, number>();
    filtered.items.forEach((opt, idx) => {
      const key = opt.group || '';
      const existing = indexByName.get(key);
      if (existing !== undefined) {
        groups[existing].entries.push({ opt, idx });
      } else {
        indexByName.set(key, groups.length);
        groups.push({ group: opt.group || null, entries: [{ opt, idx }] });
      }
    });
    return groups;
  }, [filtered.items]);

  const sizeClass = compact
    ? 'px-2 py-1 text-[12px] rounded-md'
    : 'px-3 py-2 text-[13px] rounded-lg';

  return (
    <div ref={containerRef} className={`relative ${className || 'w-full'}`}>
      <button
        ref={triggerRef}
        id={controlId}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? closeDropdown(false) : openDropdown())}
        onKeyDown={handleTriggerKeyDown}
        className={`w-full ${sizeClass} ${canClear ? 'pr-12' : ''} text-left bg-white border border-slate-300 flex items-center justify-between gap-1.5 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] disabled:bg-slate-50 disabled:text-slate-400 disabled:cursor-not-allowed cursor-pointer transition-colors`}
      >
        <span className={`truncate flex-1 ${isPlaceholder ? 'text-slate-400' : 'text-slate-900'}`}>
          {displayText}
        </span>
        <ChevronDown
          className={`${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} text-slate-400 shrink-0 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      {canClear && (
        <button
          type="button"
          aria-label="Clear selection"
          title="Clear selection"
          onClick={(e) => {
            e.stopPropagation();
            onChange(clearValue);
          }}
          className={`p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer absolute top-1/2 -translate-y-1/2 ${
            compact ? 'right-6' : 'right-7'
          }`}
        >
          <X className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} aria-hidden="true" />
        </button>
      )}

      {open && dropdownRect && createPortal(
        <div
          ref={panelRef}
          style={{
            position: 'fixed',
            top: dropdownRect.flipUp ? undefined : dropdownRect.top,
            bottom: dropdownRect.flipUp ? window.innerHeight - dropdownRect.top : undefined,
            left: dropdownRect.left,
            width: dropdownRect.width,
          }}
          className="z-[80] bg-white border border-slate-200 rounded-xl shadow-2xl overflow-hidden flex flex-col erp-modal-panel"
        >
          <div className="p-2 border-b border-slate-100 bg-slate-50/80">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={open}
                aria-controls={listId}
                aria-activedescendant={
                  activeIdx >= 0 && filtered.items[activeIdx] ? `${listId}-opt-${activeIdx}` : undefined
                }
                aria-label={searchPlaceholder}
                placeholder={searchPlaceholder}
                autoComplete="off"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                onKeyDown={handleSearchKeyDown}
                className="w-full pl-8 pr-7 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setQuery('');
                    setActiveIdx(0);
                    searchInputRef.current?.focus();
                  }}
                  className="p-0.5 text-slate-400 hover:text-slate-700 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div
            id={listId}
            role="listbox"
            aria-label={ariaLabel || placeholder}
            className="max-h-60 overflow-y-auto erp-scroll py-1"
          >
            {filtered.items.length > 0 ? (
              <>
                {groupedRender.map((g, gIdx) => (
                  <div key={g.group ?? `group-${gIdx}`}>
                    {g.group && (
                      <div className="px-3 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-slate-400">
                        {g.group}
                      </div>
                    )}
                    {g.entries.map(({ opt, idx }) => {
                      const isSelected = opt.value === value;
                      const isActive = idx === activeIdx;
                      return (
                        <button
                          key={`${opt.value}-${idx}`}
                          ref={(el) => {
                            optionRefs.current[idx] = el;
                          }}
                          id={`${listId}-opt-${idx}`}
                          type="button"
                          role="option"
                          disabled={opt.disabled}
                          aria-selected={isSelected}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            if (!opt.disabled) handleSelect(opt.value);
                          }}
                          onMouseEnter={() => {
                            if (!opt.disabled) setActiveIdx(idx);
                          }}
                          className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                            opt.disabled
                              ? 'text-slate-400 cursor-not-allowed opacity-60'
                              : isActive
                                ? 'bg-blue-50 text-[#1D4ED8] cursor-pointer'
                                : isSelected
                                  ? 'bg-slate-50 text-slate-900 font-medium cursor-pointer'
                                  : 'text-slate-700 hover:bg-slate-50 cursor-pointer'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-[12.5px] truncate font-medium">
                              {opt.label}
                            </div>
                            {opt.sublabel && (
                              <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                {opt.sublabel}
                              </div>
                            )}
                          </div>
                          {isSelected && (
                            <Check className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))}
                {showCustomOption && (
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelect(query.trim());
                    }}
                    className="w-full text-left px-3 py-2 text-[12.5px] text-[#1D4ED8] hover:bg-blue-50 border-t border-slate-100 font-medium cursor-pointer"
                  >
                    {customLabel ? customLabel(query.trim()) : `Use "${query.trim()}"`}
                  </button>
                )}
                {filtered.truncated && (
                  <div className="px-3 py-1.5 text-[11px] text-slate-400 text-center border-t border-slate-100">
                    Showing first {maxVisibleOptions} of {filtered.total} — type to narrow results
                  </div>
                )}
              </>
            ) : showCustomOption ? (
              <div className="px-3 py-4 text-center space-y-2">
                <div className="text-[12.5px] text-slate-500">{emptyMessage}</div>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(query.trim());
                  }}
                  className="text-[12.5px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  {customLabel ? customLabel(query.trim()) : `Use "${query.trim()}"`}
                </button>
              </div>
            ) : (
              <div className="px-3 py-5 text-center text-[12.5px] text-slate-500">
                {emptyMessage}
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
