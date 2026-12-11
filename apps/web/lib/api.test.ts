import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api } from './api';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('api 401 handling', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('auth', JSON.stringify({ state: { token: 't' } }));
    Object.defineProperty(window, 'location', {
      value: { replace: vi.fn() },
      writable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws ApiError carrying the HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(400, { message: 'subject must not be empty' })));
    await expect(api.mail.send({})).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: 'subject must not be empty',
    });
  });

  it('still clears auth and redirects on a 401 by default', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(401, { message: 'Unauthorized' })));
    await expect(api.mail.send({})).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      message: 'Session expired — please log in again',
    });
    expect(localStorage.getItem('auth')).toBeNull();
    expect(window.location.replace).toHaveBeenCalledWith('/login');
  });

  it('with noAuthRedirect, a 401 neither clears auth nor redirects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(401, { message: 'Unauthorized' })));
    await expect(api.mail.send({}, { noAuthRedirect: true })).rejects.toMatchObject({ status: 401 });
    expect(localStorage.getItem('auth')).not.toBeNull();
    expect(window.location.replace).not.toHaveBeenCalled();
  });

  it('sendWithFiles redirects on a 401 by default', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(401, { message: 'Unauthorized' })));
    const file = new File(['x'], 'a.txt');
    await expect(api.mail.sendWithFiles({}, [file])).rejects.toMatchObject({ status: 401 });
    expect(localStorage.getItem('auth')).toBeNull();
    expect(window.location.replace).toHaveBeenCalledWith('/login');
  });

  it('sendWithFiles honours noAuthRedirect on its own 401 branch', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(401, { message: 'Unauthorized' })));
    const file = new File(['x'], 'a.txt');
    await expect(api.mail.sendWithFiles({}, [file], { noAuthRedirect: true })).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
    });
    expect(localStorage.getItem('auth')).not.toBeNull();
    expect(window.location.replace).not.toHaveBeenCalled();
  });
});
