import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { searchOwnerEntries, type OwnerSearchEntry } from './owner-navigation';

/** Navigational search over Owner pages and Home sections (see `ownerSearchEntries`). */
export function OwnerSearch({ className = '' }: { readonly className?: string }) {
  const navigate = useNavigate();
  const id = useId();
  const listId = `${id}-results`;
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const results = searchOwnerEntries(query);
  const expanded = open && query.trim().length > 0;
  const activeIndex = Math.min(active, Math.max(results.length - 1, 0));

  function go(entry: OwnerSearchEntry) {
    setQuery('');
    setOpen(false);
    setActive(0);
    input.current?.blur();
    void navigate(entry.path);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (results.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((activeIndex + step + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const entry = results[activeIndex];
      if (expanded && entry) go(entry);
    } else if (event.key === 'Escape') {
      if (expanded) {
        event.preventDefault();
        setOpen(false);
      } else setQuery('');
    }
  }

  return (
    <div className={`luna-search ${className}`.trim()} role="search">
      <label className="sr-only" htmlFor={`${id}-input`}>
        Search shop pages and dashboard sections
      </label>
      <Search className="luna-search-icon" aria-hidden="true" />
      <input
        ref={input}
        id={`${id}-input`}
        type="search"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        placeholder="Search shop pages"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-activedescendant={
          expanded && results[activeIndex] ? `${listId}-${activeIndex}` : undefined
        }
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <div className="luna-search-popover" hidden={!expanded}>
        <ul id={listId} role="listbox" aria-label="Pages and sections">
          {results.map((entry, index) => (
            <li
              key={entry.path}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              // Keep focus in the input so the click lands before blur closes the list.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => go(entry)}
              onMouseEnter={() => setActive(index)}
            >
              <span>{entry.label}</span>
              <small>{entry.kind}</small>
            </li>
          ))}
        </ul>
        {results.length === 0 && (
          <p className="luna-search-empty">
            No matching page or section. Search covers LUNA Owner pages and dashboard sections, not
            individual records.
          </p>
        )}
      </div>
      {/* Not role="status": pages own the status role; this only announces the result count. */}
      <span className="luna-search-count" aria-live="polite">
        {expanded ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : ''}
      </span>
    </div>
  );
}
