import { Suspense, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Pencil } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import { OwnerPageTitle } from './OwnerPageTitle';
import { ownerSettingsSections } from './owner-navigation';
import {
  maxShopNameLength,
  normaliseShopName,
  readShopName,
  renameShop,
  validateShopName,
} from './shop-name';
import '../../styles/luna-owner-operations.css';
import '../../styles/luna-owner-settings.css';

/** Account → Settings: section navigation beside the selected section. */
export default function OwnerSettingsPage() {
  return (
    <section className="owner-page luna-settings">
      <OwnerPageTitle>Settings</OwnerPageTitle>
      <p className="luna-settings-intro">
        Manage your shop and the people who have access to LUNA.
      </p>
      <div className="luna-settings-layout">
        <nav className="luna-settings-nav" aria-label="Settings sections">
          <ul>
            {ownerSettingsSections.map(({ id, label, path, icon: Icon, description }) => (
              <li key={id}>
                <NavLink
                  to={path}
                  className="luna-settings-nav-link"
                  aria-label={label}
                  aria-describedby={`settings-nav-${id}-description`}
                >
                  <Icon className="luna-settings-nav-icon" aria-hidden="true" />
                  <span className="luna-settings-nav-text">
                    <strong>{label}</strong>
                    <small id={`settings-nav-${id}-description`}>{description}</small>
                  </span>
                  <ChevronRight className="luna-settings-nav-chevron" aria-hidden="true" />
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="luna-settings-content">
          <Suspense fallback={<p role="status">Loading…</p>}>
            <Outlet />
          </Suspense>
        </div>
      </div>
    </section>
  );
}

const failureCopy = {
  invalid: 'LUNA couldn’t accept that name. Use 1 to 120 letters, numbers or symbols.',
  not_authorized: 'Only the shop Owner can change the shop name.',
  unavailable:
    'We couldn’t save the shop name. Check your connection and try again. Your shop name hasn’t changed.',
} as const;

/** Settings → Shop name: the server's name, edited in place and saved through the Owner RPC. */
export function ShopNameSettings() {
  const { account, applyConfirmedShopName } = useAccess();
  const queryClient = useQueryClient();
  const shopId = account?.shopId ?? null;
  const queryKey = ['owner', shopId, account?.authGeneration, 'shop-profile'] as const;
  const shop = useQuery({
    queryKey,
    queryFn: () => readShopName(shopId ?? ''),
    enabled: shopId !== null,
    retry: 1,
  });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const fieldId = useId();
  const confirmed = shop.data;

  useEffect(() => {
    if (editing) input.current?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      editButton.current?.focus();
    }
  }, [editing]);

  // Keep every LUNA screen on the server's name, including one changed elsewhere.
  useEffect(() => {
    if (shopId && confirmed) applyConfirmedShopName(shopId, confirmed);
  }, [applyConfirmedShopName, confirmed, shopId]);

  function startEditing() {
    if (!confirmed) return;
    setDraft(confirmed);
    setFieldError(null);
    setFormError('');
    setNotice('');
    setEditing(true);
  }

  function cancel() {
    setEditing(false);
    setFieldError(null);
    setFormError('');
    restoreFocus.current = true;
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !shopId || !confirmed) return;
    setFormError('');
    setNotice('');
    const problem = validateShopName(draft);
    setFieldError(problem);
    if (problem) return;
    const name = normaliseShopName(draft);
    if (name === confirmed) {
      setEditing(false);
      restoreFocus.current = true;
      return;
    }
    inFlight.current = true;
    setSaving(true);
    const result = await renameShop(shopId, name, confirmed);
    if (result.ok) {
      // Show what the server now holds, read back from the shop record.
      const saved = await readShopName(shopId).catch(() => result.shopName);
      queryClient.setQueryData(queryKey, saved);
      applyConfirmedShopName(shopId, saved);
      void queryClient.invalidateQueries({ queryKey: ['owner', shopId, account?.authGeneration] });
      setEditing(false);
      restoreFocus.current = true;
      setNotice('Shop name saved.');
    } else if (result.reason === 'stale') {
      queryClient.setQueryData(queryKey, result.shopName);
      setFormError(
        `The shop name was changed to “${result.shopName}” while you were editing. Check your new name and save again.`,
      );
    } else setFormError(failureCopy[result.reason]);
    inFlight.current = false;
    setSaving(false);
  }

  return (
    <section className="luna-settings-section" aria-labelledby="settings-shop-title">
      <header className="luna-settings-section-head">
        <h2 id="settings-shop-title">Shop name</h2>
        <p>Shown on LUNA screens for you and your Workers. Renaming doesn’t change your records.</p>
      </header>
      <article className="owner-card luna-settings-card">
        {shop.isPending && shopId ? (
          <p role="status">Loading your shop name…</p>
        ) : shop.isError || !confirmed ? (
          <div role="alert" className="luna-settings-load-error">
            <p>Your shop name couldn’t be loaded. Check your connection and try again.</p>
            <button
              type="button"
              className="luna-settings-secondary"
              onClick={() => void shop.refetch()}
            >
              Try again
            </button>
          </div>
        ) : editing ? (
          <form className="luna-settings-form" onSubmit={(event) => void save(event)} noValidate>
            <label htmlFor={fieldId}>Shop name</label>
            <input
              ref={input}
              id={fieldId}
              name="shopName"
              type="text"
              autoComplete="organization"
              maxLength={maxShopNameLength + 20}
              value={draft}
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={`${fieldId}-hint${fieldError ? ` ${fieldId}-error` : ''}`}
              onChange={(event) => setDraft(event.target.value)}
              disabled={saving}
            />
            <p id={`${fieldId}-hint`} className="luna-settings-hint">
              Up to {maxShopNameLength} characters.
            </p>
            {fieldError && (
              <p id={`${fieldId}-error`} className="luna-settings-field-error">
                {fieldError}
              </p>
            )}
            {formError && (
              <p role="alert" className="owner-inline-error">
                {formError}
              </p>
            )}
            <div className="luna-settings-actions">
              <button type="submit" className="luna-settings-primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
              <button
                type="button"
                className="luna-settings-secondary"
                onClick={cancel}
                disabled={saving}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="luna-settings-value-row">
            <div>
              <span className="luna-settings-label">Current shop name</span>
              <p className="luna-settings-value">{confirmed}</p>
            </div>
            <button
              ref={editButton}
              type="button"
              className="luna-settings-secondary"
              onClick={startEditing}
              aria-label="Edit shop name"
            >
              <Pencil aria-hidden="true" />
              Edit
            </button>
          </div>
        )}
        <p role="status" className="luna-settings-notice">
          {editing ? '' : notice}
        </p>
      </article>
    </section>
  );
}
