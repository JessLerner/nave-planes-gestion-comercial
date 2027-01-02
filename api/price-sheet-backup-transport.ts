import { Buffer } from 'node:buffer';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const writerErrorCodes = new Set([
  'destination_missing','destination_unavailable','privacy','period_folder',
  'duplicate','file_metadata','drive_request','writer_operation',
]);

export class PriceScriptResponseError extends Error {
  constructor(readonly reason: string) {
    super('No se pudo verificar la respuesta privada de Google.');
  }
}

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
        throw new PriceScriptResponseError('redirect');
      }
      response = await fetch(target,{redirect:'error',signal});
    }
    if (!response.ok) throw new PriceScriptResponseError('http');
    const result = await response.json() as {nonce?:unknown; payload?:unknown; signature?:unknown} | null;
    if (!result || result.nonce !== nonce || typeof result.payload !== 'string' ||
        typeof result.signature !== 'string' || !/^[\w-]{43}$/.test(result.signature) ||
        !timingSafeEqual(Buffer.from(result.signature),Buffer.from(sign(['listas-'+config.purpose+'-response',nonce,result.payload].join('\n'))))) {
      throw new PriceScriptResponseError('signature');
    }
    const signed = JSON.parse(result.payload) as {error?:unknown} | null;
    if (config.purpose === 'backup' && typeof signed?.error === 'string' && writerErrorCodes.has(signed.error)) {
      throw new PriceScriptResponseError(signed.error);
    }
    return signed;
  };
}
