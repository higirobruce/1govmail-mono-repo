import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import {
  resolveCapabilities, ALL_CAPABILITIES, type SettingsCapabilities,
} from '@/app/(app)/settings/capabilities';

/**
 * The signed-in account's effective capabilities, from the same cached
 * `['settings']` query the compose modal and mail page already share.
 * Until it resolves (or if it fails) everything is treated as supported, so a
 * control is only ever hidden once the server has said it is off.
 */
export function useCapabilities(): SettingsCapabilities {
  const { data } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.settings.get(),
    staleTime: 5 * 60_000,
  });
  return data ? resolveCapabilities(data.capabilities) : ALL_CAPABILITIES;
}
