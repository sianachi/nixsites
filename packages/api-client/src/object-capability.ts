/** The issuer chooses the endpoint. No credentials or redirects may accompany an object capability. */
export function objectCapabilityUrl(value: string): URL {
  const url = new URL(value);
  const loopback =
    url.hostname === 'localhost' ||
    url.hostname.endsWith('.localhost') ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new TypeError('Object capabilities must use HTTPS outside local development.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new TypeError('Object capabilities cannot contain URL credentials.');
  }
  return url;
}

export async function capabilityFetch(value: string, init: RequestInit): Promise<Response> {
  const response = await fetch(objectCapabilityUrl(value), {
    ...init,
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok)
    throw new Error(`The object capability was refused (${String(response.status)}).`);
  return response;
}
