import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const get = vi.fn();
vi.mock('@/lib/api', () => ({ api: { settings: { get: (...a: unknown[]) => get(...a) } } }));

import { useCapabilities } from './useCapabilities';

const wrap = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
};

describe('useCapabilities', () => {
  it('is everything-on until the server answers, and when it cannot', async () => {
    get.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useCapabilities(), { wrapper: wrap() });
    expect(result.current.freeBusy).toBe(true);
    expect(result.current.inviteReply).toBe(true);
  });

  it('reflects the three flags that make the server answer 400', async () => {
    get.mockResolvedValue({ capabilities: { freeBusy: false, inviteReply: false, attachmentUpload: false } });
    const { result } = renderHook(() => useCapabilities(), { wrapper: wrap() });
    await waitFor(() => expect(result.current.freeBusy).toBe(false));
    expect(result.current.inviteReply).toBe(false);
    expect(result.current.attachmentUpload).toBe(false);
    expect(result.current.galSearch).toBe(true);
  });
});
