import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const webApp = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;

export function authenticatedPriceAppsScript(config: {
  url: string;
  signingKey: string;
  purpose: 'reader' | 'backup';
}) {
  if (!webApp.test(config.url) || config.signingKey.length < 32) {
    throw new Error('La configuración del escritor privado no está habilitada.');
  }
  const sign = (value: string) => createHmac('sha256',config.signingKey).update(value).digest('base64url');
  return async (request: unknown): Promise<unknown> => {
    const stamp = String(Date.now());
    const nonce = randomUUID();
    const payload = JSON.stringify(request);
    const signature = sign(['listas-'+config.purpose+'-request',stamp,nonce,payload].join('\n'));
    const signal = AbortSignal.timeout(25000);
    let response = await fetch(config.url,{
      method:'POST',redirect:'manual',signal,
      headers:{'content-type':'application/json'},
      body:JSON.stringify({stamp,nonce,payload,signature}),
    });
    if (response.status === 302 || response.status === 303) {
      const target = new URL(response.headers.get('location') ?? config.url);
      if (target.origin !== 'https://script.googleusercontent.com' || target.pathname !== '/macros/echo') {
        throw new Error('Google no devolvió el resultado privado del escritor.');
      }
      response = await fetch(target,{redirect:'error',signal});
    }
    if (!response.ok) throw new Error('El escritor privado no respondió.');
    const result = await response.json() as {nonce?:unknown; payload?:unknown; signature?:unknown} | null;
    if (!result || result.nonce !== nonce || typeof result.payload !== 'string' ||
        typeof result.signature !== 'string' || !/^[\w-]{43}$/.test(result.signature) ||
        !timingSafeEqual(Buffer.from(result.signature),Buffer.from(sign(['listas-'+config.purpose+'-response',nonce,result.payload].join('\n'))))) {
      throw new Error('El resultado del respaldo no tiene una firma válida.');
    }
    return JSON.parse(result.payload);
  };
}
