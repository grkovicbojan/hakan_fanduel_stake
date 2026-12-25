// All four projects use the signed-in site origin. Secrets never enter the build.
export async function call(method, url, body, headers = {}, signal) {
  const binary = body instanceof Blob;
  const response = await fetch(url, {
    method, signal,
    cache: 'no-store',
    headers: { ...(method !== 'GET' && { 'X-Portal-Request': '1' }),
      ...(body != null && { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }), ...headers },
    body: binary ? body : body == null ? undefined : JSON.stringify(body),
  });
  if (response.status === 401 && url !== '/api/login') {
    window.dispatchEvent(new Event('session-ended'));
  }
  if (response.status === 403 && url !== '/api/me') window.dispatchEvent(new Event('access-denied'));
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.message || data?.error || `Request failed (HTTP ${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export const qs = params => new URLSearchParams(
  Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== '')
).toString();
