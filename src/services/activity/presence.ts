// Mount once per authenticated tab. Dispose on sign-out, session replacement
// or unmount. Transport uses existing authenticated fetch, bound to that session.
// Only an interaction flag leaves this tab. No key, target, location or tab ID.
type Send = (active: boolean, signal: AbortSignal) => Promise<'ok' | 'revoked'>;

const endpoint = '/api/activity/presence';

export async function sendPresencePulse(
  accessToken: string,
  active: boolean,
  signal: AbortSignal,
): Promise<'ok' | 'revoked'> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ active }),
    signal,
  });
  if (response.status === 401 || response.status === 403) return 'revoked';
  if (!response.ok) throw new Error('No se pudo actualizar la presencia.');
  return 'ok';
}

export async function closePresenceSession(accessToken: string): Promise<void> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ logout: true }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('No se pudo cerrar la presencia.');
}

export function startPresence(send: Send): () => void {
  let active = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let request: AbortController | undefined;
  const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
  function interaction(event: Event) {
    if (event.isTrusted && !document.hidden) active = true;
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
    request?.abort();
    for (const event of events) window.removeEventListener(event, interaction, true);
    window.removeEventListener('online', resume);
    window.removeEventListener('pageshow', resume);
    document.removeEventListener('visibilitychange', resume);
  }
  let lastAttempt = -Infinity;
  function resume() {
    if (!document.hidden && performance.now() - lastAttempt >= 55_000) void pulse();
  }
  async function pulse() {
    if (stopped || request) return;
    clearTimeout(timer);
    const started = lastAttempt = performance.now();
    const current = request = new AbortController();
    const timeout = setTimeout(() => current.abort(), 12_000);
    const signal = active;
    active = false;
    try {
      if (await send(signal, current.signal) === 'revoked') stop();
    } catch {
      // No immediate retries or replay of stale activity after an outage.
    } finally {
      clearTimeout(timeout);
      request = undefined;
      if (!stopped) {
        const delay = 55_000 + Math.random() * 10_000;
        timer = setTimeout(pulse, Math.max(0, delay - (performance.now() - started)));
      }
    }
  }

  for (const event of events) window.addEventListener(event, interaction, { passive: true, capture: true });
  window.addEventListener('online', resume);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', resume);
  // Closing one tab must not disconnect the others. The server merges pulses
  // by session and expires silence after three minutes, even on network loss.
  void pulse();
  return stop;
}
