import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('application shell', () => {
  it.each([
    ['/sign-in', 'Sign in'],
    ['/owner', 'Owner home'],
    ['/worker', 'Worker home'],
  ])('renders %s placeholder', async (path, heading) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
  });
});
