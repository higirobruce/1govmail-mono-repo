import { GUARDS_METADATA } from '@nestjs/common/constants';
import { TodayController } from './today.controller';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';

describe('TodayController', () => {
  const svc = { getToday: jest.fn().mockResolvedValue({ ok: 1 }), updatePrefs: jest.fn().mockResolvedValue({}) } as any;
  const ctrl = new TodayController(svc);
  const req = { user: { sub: 'u1' } } as any;

  it('is JWT-guarded', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, TodayController)).toContain(JwtAuthGuard);
  });
  it('takes the user from the token, never from the query', async () => {
    await ctrl.get(req, 'UTC', '2026-12-11');
    expect(svc.getToday).toHaveBeenCalledWith('u1', { tz: 'UTC', date: '2026-12-11' });
  });
  it('passes prefs through for the token user', async () => {
    await ctrl.updatePrefs(req, { mode: 'tab' });
    expect(svc.updatePrefs).toHaveBeenCalledWith('u1', { mode: 'tab' });
  });
});
