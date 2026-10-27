import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionStartActions } from './SessionStartActions';

afterEach(cleanup);

describe('SessionStartActions', () => {
  it('requires an explicit open action, then offers explicit trading activation', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onActivate = vi.fn();
    const { rerender } = render(
      <SessionStartActions
        state="closed"
        online
        busy={false}
        onOpen={onOpen}
        onActivate={onActivate}
      />,
    );

    expect(onOpen).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Open shop session' }));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Start trading' })).not.toBeInTheDocument();

    rerender(
      <SessionStartActions
        state="open"
        online
        busy={false}
        onOpen={onOpen}
        onActivate={onActivate}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Start trading' }));
    expect(onActivate).toHaveBeenCalledOnce();
  });

  it('requires an online, current session state and does not offer actions while trading or closing', () => {
    const onOpen = vi.fn();
    const onActivate = vi.fn();
    const { rerender } = render(
      <SessionStartActions
        state="closed"
        online={false}
        busy={false}
        onOpen={onOpen}
        onActivate={onActivate}
      />,
    );
    expect(screen.getByRole('button', { name: 'Open shop session' })).toBeDisabled();
    expect(screen.getByText('Connect to open or start a shop session.')).toBeInTheDocument();

    rerender(
      <SessionStartActions
        state="unavailable"
        online
        busy={false}
        onOpen={onOpen}
        onActivate={onActivate}
      />,
    );
    expect(
      screen.queryByRole('button', { name: /open shop|start trading/i }),
    ).not.toBeInTheDocument();

    rerender(
      <SessionStartActions
        state="active"
        online
        busy={false}
        onOpen={onOpen}
        onActivate={onActivate}
      />,
    );
    expect(
      screen.queryByRole('button', { name: /open shop|start trading/i }),
    ).not.toBeInTheDocument();
  });

  it('shows a canonical session error without offering a duplicate new session', () => {
    render(
      <SessionStartActions
        state="closed"
        online
        busy={false}
        error="A session is already open. Refresh to see its state."
        onOpen={vi.fn()}
        onActivate={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('A session is already open.');
  });
});
