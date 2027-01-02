import { Buffer } from 'node:buffer';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const writerErrorCodes = new Set([
  'destination_missing','destination_unavailable','privacy','period_folder',
  'duplicate','file_metadata','drive_request','writer_operation',
]);

export class PriceScriptResponseError extends Error {
  constructor(readonly reason: string, message = 'No se pudo verificar la respuesta privada de Google.') {
    super(message);
  }
}

const webApp = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;

async function fetchPriceScript(url: string | URL, options: RequestInit, failure: string) {
  try {
    return await fetch(url,options);
  } catch {
    throw new PriceScriptResponseError(failure);
  }
}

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
    // Keep the signed wire payload ASCII. JSON parsing restores the original
    // commercial name, including accents, without relying on charset defaults.
    const payload = JSON.stringify(request).replace(/[^\x00-\x7f]/g,
      character => '\\u' + character.charCodeAt(0).toString(16).padStart(4,'0'));
    const signature = sign(['listas-'+config.purpose+'-request',stamp,nonce,payload].join('\n'));
    const signal = AbortSignal.timeout(config.purpose === 'backup' ? 9000 : 25000);
    let response = await fetchPriceScript(config.url,{
      method:'POST',redirect:'manual',signal,
      headers:{'content-type':'application/json'},
      body:JSON.stringify({stamp,nonce,payload,signature}),
    },'post_fetch');
    if (response.status === 302 || response.status === 303) {
      const target = new URL(response.headers.get('location') ?? config.url);
      if (target.origin !== 'https://script.googleusercontent.com' || target.pathname !== '/macros/echo') {
        throw new PriceScriptResponseError('redirect');
      }
      response = await fetchPriceScript(target,{redirect:'manual',signal},'result_fetch');
      if (response.status >= 300 && response.status < 400) {
        throw new PriceScriptResponseError('result_redirect');
      }
    }
    if (!response.ok) throw new PriceScriptResponseError('http');
    let result: {nonce?:unknown; payload?:unknown; signature?:unknown} | null;
    try {
      result = await response.json() as typeof result;
    } catch {
      throw new PriceScriptResponseError('result_json');
    }
    if (!result || result.nonce !== nonce || typeof result.payload !== 'string' ||
        typeof result.signature !== 'string' || !/^[\w-]{43}$/.test(result.signature) ||
        !timingSafeEqual(Buffer.from(result.signature),Buffer.from(sign(['listas-'+config.purpose+'-response',nonce,result.payload].join('\n'))))) {
      throw new PriceScriptResponseError('signature');
    }
    let signed: {error?:unknown} | null;
    try {
      signed = JSON.parse(result.payload) as typeof signed;
    } catch {
      throw new PriceScriptResponseError('signed_json');
    }
    if (config.purpose === 'backup' && typeof signed?.error === 'string' && writerErrorCodes.has(signed.error)) {
      throw new PriceScriptResponseError(signed.error);
    }
    return signed;
  };
}
