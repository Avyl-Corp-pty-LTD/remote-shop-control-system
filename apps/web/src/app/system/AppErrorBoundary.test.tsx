import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary, RoutedErrorBoundary } from './AppErrorBoundary';
import { isChunkLoadError } from './chunk-load-error';

let shouldThrow = true;
let thrown: unknown = new Error('secret internal detail: shop 1234 password');
function Bomb() {
  if (shouldThrow) throw thrown;
  return <p>Recovered content</p>;
}

beforeEach(() => {
  shouldThrow = true;
  thrown = new Error('secret internal detail: shop 1234 password');
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AppErrorBoundary', () => {
  it('shows a LUNA-branded recovery screen instead of a blank page', () => {
    const { container } = render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(container.querySelector('.luna-system-page')).not.toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Anything you already saved is kept.');
  });

  it('never shows the error text to the person, only to the console for support', () => {
    const { container } = render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(container.textContent).not.toMatch(/secret internal detail|password|1234/u);
    expect(console.error).toHaveBeenCalled();
  });

  it('offers only safe actions: Try again and Reload, no sign-out or data change', () => {
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload LUNA' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign out/iu })).toBeNull();
  });

  it('Try again re-renders and recovers once the cause is gone', () => {
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Recovered content')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Something went wrong' })).toBeNull();
  });

  it('Try again that fails again stays on the recovery screen (no loop, no blank)', () => {
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
  });

  it('Reload LUNA reloads the page', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload LUNA' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('a page that failed to download only offers a reload, because a failed import cannot be retried', () => {
    thrown = new TypeError('Failed to fetch dynamically imported module: /assets/Page-abc.js');
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('heading', { name: 'LUNA could not load this page' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reload LUNA' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('says plainly that the device is offline when a page could not be downloaded offline', () => {
    thrown = new TypeError('Failed to fetch dynamically imported module: /assets/Page-abc.js');
    vi.stubGlobal('navigator', { ...window.navigator, onLine: false });
    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );
    expect(screen.getByRole('heading', { name: 'You are offline' })).toBeVisible();
    expect(screen.getByText(/not saved for offline use/u)).toBeInTheDocument();
  });
});

describe('RoutedErrorBoundary', () => {
  it('leaving the failed page (browser Back or a link) clears the error', () => {
    // Navigation lives outside the boundary, as the browser's own history does.
    function History() {
      const navigate = useNavigate();
      return (
        <button onClick={() => navigate('/ok')} type="button">
          history: go to /ok
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={['/bad']}>
        <History />
        <RoutedErrorBoundary>
          <Routes>
            <Route element={<Bomb />} path="/bad" />
            <Route element={<p>Healthy page</p>} path="/ok" />
          </Routes>
        </RoutedErrorBoundary>
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'history: go to /ok' }));
    expect(screen.getByText('Healthy page')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Something went wrong' })).toBeNull();
  });

  it('clears when the route key changes while the error is showing', async () => {
    function Harness({ path }: { path: string }) {
      return (
        <MemoryRouter initialEntries={[path]}>
          <AppErrorBoundary resetKey={path}>
            <Bomb />
          </AppErrorBoundary>
        </MemoryRouter>
      );
    }
    const { rerender } = render(<Harness path="/bad" />);
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    shouldThrow = false;
    await act(async () => {
      rerender(<Harness path="/ok" />);
    });
    expect(screen.getByText('Recovered content')).toBeInTheDocument();
  });
});

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: https://x/assets/a.js',
    'error loading dynamically imported module',
    'Importing a module script failed.',
    'Loading chunk 12 failed.',
  ])('recognises %s', (message) => {
    expect(isChunkLoadError(new Error(message))).toBe(true);
  });
  it('does not treat an ordinary error as a download failure', () => {
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});
