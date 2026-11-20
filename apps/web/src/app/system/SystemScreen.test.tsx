import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AccessDeniedScreen,
  AuthLoadingScreen,
  ErrorScreen,
  NotFoundScreen,
  OfflineScreen,
  PageLoading,
  PageLoadingScreen,
  RecoveryScreen,
  StartupScreen,
  SystemButton,
  SystemLink,
} from './SystemScreen';

function show(node: React.ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

afterEach(cleanup);

describe('LUNA system screens', () => {
  const screens: [string, React.ReactNode, string][] = [
    ['StartupScreen', <StartupScreen key="a" />, 'Starting LUNA…'],
    ['AuthLoadingScreen', <AuthLoadingScreen key="b" />, 'Checking your access…'],
    ['PageLoadingScreen', <PageLoadingScreen key="c" />, 'Opening LUNA…'],
    ['NotFoundScreen', <NotFoundScreen key="d" />, 'Page not found'],
    [
      'OfflineScreen',
      <OfflineScreen key="e" message="Connect first." title="Internet needed" />,
      'Internet needed',
    ],
    [
      'ErrorScreen',
      <ErrorScreen key="f" message="It failed." title="Something failed" />,
      'Something failed',
    ],
    [
      'AccessDeniedScreen',
      <AccessDeniedScreen key="g" message="Not allowed." title="Shop access ended" />,
      'Shop access ended',
    ],
    [
      'RecoveryScreen',
      <RecoveryScreen key="h" message="Checking." title="Checking this account" />,
      'Checking this account',
    ],
  ];

  it.each(screens)(
    '%s carries the LUNA brand mark and one labelled heading',
    (_name, node, heading) => {
      const { container } = show(node);
      expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      expect(container.querySelector('.luna-system-page')).not.toBeNull();
      expect(container.querySelector('img[src="/brand/luna/luna-symbol.png"]')).not.toBeNull();
      expect(container.querySelector('.luna-system-brand')).toHaveTextContent('LUNA');
      // The brand image is decorative: the heading is the accessible name.
      expect(container.querySelector('.luna-system-brand img')).toHaveAttribute('alt', '');
      expect(container.querySelectorAll('h1')).toHaveLength(1);
    },
  );

  it('the authentication loading screen is a polite, busy status with the approved wording', () => {
    const { container } = show(<AuthLoadingScreen />);
    expect(screen.getByRole('status')).toHaveTextContent('Preparing your LUNA workspace.');
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(container.querySelector('svg[aria-hidden="true"].luna-system-spin')).not.toBeNull();
  });

  it('shows no shop, person or protected data on the loading screens', () => {
    for (const node of [<AuthLoadingScreen key="a" />, <StartupScreen key="b" />]) {
      const { container, unmount } = show(node);
      expect(container.textContent).not.toMatch(/shop name|owner|worker|cash|stock|sales|R\d/iu);
      unmount();
    }
  });

  it('failures are announced as alerts and warnings are not alarmist', () => {
    show(<ErrorScreen message="It failed." title="Something failed" />);
    expect(screen.getByRole('alert')).toHaveTextContent('It failed.');
    cleanup();
    show(<OfflineScreen message="Connect first." title="Internet needed" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the not-found screen offers a safe way back to LUNA home', () => {
    show(<NotFoundScreen />);
    expect(screen.getByRole('link', { name: 'Go to LUNA home' })).toHaveAttribute('href', '/');
  });

  it('actions are real buttons and links with the shared button styling', () => {
    show(
      <ErrorScreen
        actions={
          <>
            <SystemButton onClick={() => undefined}>Try again</SystemButton>
            <SystemLink quiet to="/sign-in">
              Go to sign in
            </SystemLink>
          </>
        }
        message="It failed."
        title="Something failed"
      />,
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveClass('luna-system-button');
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveClass(
      'luna-system-button-quiet',
    );
  });

  it('in-shell page loading is compact, announced, and takes over no viewport', () => {
    const { container } = show(<PageLoading label="Loading this page…" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading this page…');
    expect(container.querySelector('.luna-system-page')).toBeNull();
  });
});
