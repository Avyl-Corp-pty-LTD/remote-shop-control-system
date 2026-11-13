import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import { CircleUserRound, LogOut, Server, Settings, User } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import { signOutAfterInspection } from '../../app/sign-out';
import { ownerSettingsPath } from './owner-navigation';

/** Account actions for the Owner: identity, Settings, System status and sign-out. */
export function OwnerAccountActions({ onNavigate }: { readonly onNavigate?: () => void }) {
  const { account, signOut, inspectSignOutWork } = useAccess();
  const [signingOut, setSigningOut] = useState(false);
  return (
    <>
      <p className="luna-account-identity">
        <strong>{account?.shopName ?? 'Shop'}</strong>
        <span>Owner account</span>
      </p>
      <Link className="luna-account-action" to={ownerSettingsPath} onClick={onNavigate}>
        <Settings aria-hidden="true" />
        Settings
      </Link>
      <Link className="luna-account-action" to="/owner#system" onClick={onNavigate}>
        <Server aria-hidden="true" />
        System status
      </Link>
      <button
        type="button"
        className="luna-account-action"
        disabled={signingOut}
        onClick={() => {
          setSigningOut(true);
          void signOutAfterInspection(inspectSignOutWork, signOut).finally(() =>
            setSigningOut(false),
          );
        }}
      >
        <LogOut aria-hidden="true" />
        Sign out
      </button>
    </>
  );
}

/** Content blocks the expanded Account pill must not sit over. Leaf panels, not grid wrappers. */
const accountObstacles =
  '.luna-panel, .owner-page > :not(.luna-home-grid):not(.luna-home-more), .owner-page > h1';

/**
 * True while dashboard content occupies the strip the expanded Account pill would overhang
 * beyond the sidebar column. The strip is an IntersectionObserver root margin built from the
 * pill's expanded geometry (`--luna-account-w`), so retracting the pill never changes the strip
 * and cannot cause flicker. The browser reports crossings; nothing polls on scroll.
 */
function useAccountOverlap(pill: RefObject<HTMLButtonElement | null>) {
  const [overlap, setOverlap] = useState(false);
  useEffect(() => {
    const button = pill.current;
    const side = button?.closest('.luna-side');
    const content = document.getElementById('owner-main');
    if (!button || !side || !content || typeof IntersectionObserver === 'undefined') return;
    let observer: IntersectionObserver | null = null;
    const observed = new Set<Element>();
    const hits = new Set<Element>();
    let frame = 0;
    const scan = () => {
      if (!observer) return;
      for (const element of content.querySelectorAll(accountObstacles))
        if (!observed.has(element)) {
          observed.add(element);
          observer.observe(element);
        }
      for (const element of [...observed])
        if (!element.isConnected) {
          observed.delete(element);
          hits.delete(element);
          observer.unobserve(element);
        }
      setOverlap(hits.size > 0);
    };
    const build = () => {
      observer?.disconnect();
      observer = null;
      observed.clear();
      hits.clear();
      const pillBox = button.getBoundingClientRect();
      const sideBox = side.getBoundingClientRect();
      const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const declared = parseFloat(getComputedStyle(button).getPropertyValue('--luna-account-w'));
      const expanded = (Number.isFinite(declared) ? declared : 8.5) * rootFont;
      const left = sideBox.right;
      const right = pillBox.left + expanded + 12;
      // Hidden (phone drawer) or fully inside the sidebar column: nothing can collide.
      if (pillBox.height === 0 || !Number.isFinite(right) || right <= left) {
        setOverlap(false);
        return;
      }
      const viewportWidth = document.documentElement.clientWidth;
      const margin = [
        pillBox.top - 8,
        viewportWidth - right,
        window.innerHeight - pillBox.bottom - 8,
        left,
      ]
        .map((inset) => `${-Math.max(0, Math.round(inset))}px`)
        .join(' ');
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries)
            if (entry.isIntersecting && entry.intersectionRect.width > 0) hits.add(entry.target);
            else hits.delete(entry.target);
          setOverlap(hits.size > 0);
        },
        { rootMargin: margin },
      );
      scan();
    };
    const schedule = (task: () => void) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(task);
    };
    build();
    const onResize = () => schedule(build);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
    sizes?.observe(side);
    window.addEventListener('resize', onResize);
    const mutations = new MutationObserver(() => schedule(scan));
    mutations.observe(content, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      sizes?.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', onResize);
    };
  }, [pill]);
  return overlap;
}

/**
 * `side` is the sidebar Account pill whose label retracts when space is short;
 * `header` is the profile button in the top bar.
 */
export function OwnerAccountMenu({ variant }: { readonly variant: 'side' | 'header' }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const overlap = useAccountOverlap(trigger);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const label = variant === 'side' ? 'Account' : 'Profile';
  return (
    <div
      ref={root}
      className={`luna-account luna-account-${variant}`}
      data-retracted={variant === 'side' && overlap ? 'true' : undefined}
    >
      <button
        ref={trigger}
        type="button"
        className={variant === 'side' ? 'luna-account-pill' : 'luna-icon-button luna-profile'}
        aria-expanded={open}
        aria-controls={`${id}-menu`}
        onClick={() => setOpen((value) => !value)}
      >
        {variant === 'side' ? (
          <>
            <span className="luna-account-avatar" aria-hidden="true">
              <CircleUserRound />
            </span>
            <span className="luna-account-label">{label}</span>
          </>
        ) : (
          <>
            <User aria-hidden="true" />
            <span className="sr-only">{label}</span>
          </>
        )}
      </button>
      <div
        id={`${id}-menu`}
        className="luna-account-menu"
        role="group"
        aria-label={`${label} actions`}
        hidden={!open}
      >
        <OwnerAccountActions onNavigate={() => setOpen(false)} />
      </div>
    </div>
  );
}
