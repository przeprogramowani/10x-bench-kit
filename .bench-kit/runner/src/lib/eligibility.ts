/** Legacy attempts can carry a provider flag without infra_failure. */
export function exclusion(a: { quota?: unknown; stopped?: unknown; resource_kill?: unknown; provider_error?: unknown; infra_failure?: unknown }): string | null {
  if (a.quota) return "limit subskrypcji (quota)";
  if (a.stopped) return "zatrzymana";
  if (a.resource_kill === true) return "kill sygnałem";
  if (a.provider_error === true) return "błąd dostawcy po retry";
  return a.infra_failure === true ? "awaria infrastruktury" : null;
}
