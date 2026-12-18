// The two pako 2.x functions Longwave uses (pako ships no types; @types/pako is an empty stub).
declare module "pako" {
  interface DeflateOptions {
    level?: number;
    memLevel?: number;
    dictionary?: Uint8Array;
  }
  interface InflateOptions {
    dictionary?: Uint8Array;
  }
  const pako: {
    deflateRaw(data: Uint8Array, options?: DeflateOptions): Uint8Array;
    inflateRaw(data: Uint8Array, options?: InflateOptions): Uint8Array;
  };
  export default pako;
}
