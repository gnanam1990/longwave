// The pako 2.x parts Longwave uses (pako ships no types; @types/pako is an empty stub).
declare module "pako" {
  interface DeflateOptions {
    level?: number;
    memLevel?: number;
    dictionary?: Uint8Array;
  }
  interface InflateOptions {
    dictionary?: Uint8Array;
    raw?: boolean;
    chunkSize?: number;
  }
  interface Inflater {
    onData(chunk: Uint8Array): void;
    push(data: Uint8Array, flush?: boolean): boolean;
    err: number;
    msg: string;
    ended: boolean;
  }
  const pako: {
    deflateRaw(data: Uint8Array, options?: DeflateOptions): Uint8Array;
    inflateRaw(data: Uint8Array, options?: InflateOptions): Uint8Array;
    Inflate: new (options?: InflateOptions) => Inflater;
  };
  export default pako;
}
