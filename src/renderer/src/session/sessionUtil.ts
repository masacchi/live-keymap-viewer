/** セッションと、その中のループが共通で使う小さな関数。 */

import { TransportError } from '../hid/transport'

/**
 * タイムアウト(相手が詰まっているだけかもしれない)か、それ以外の失敗か。
 *
 * WebHidTransportとNativeTransportはタイムアウトだけをTransportErrorにし、書き込みそのものの失敗
 * (デバイスが消えた・開けていない)はほかの例外を投げる(hid/transport.ts・nativeTransport.ts)。
 */
export function isTimeout(error: unknown): boolean {
  return error instanceof TransportError
}

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))
