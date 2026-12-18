/**
 * LoRa time on air (Semtech AN1200.13 formula) for the Meshtastic modem presets, so the
 * simulated link spends the same airtime a real radio would.
 *
 * The preset numbers (spreading factor, bandwidth, coding rate) are Meshtastic's published
 * presets; the 16-symbol preamble and the 16-byte radio header are Meshtastic's defaults.
 * These are estimates: a real node adds its own retries and rebroadcasts.
 */
export interface LoraPreset {
  name: string;
  spreadingFactor: number;
  bandwidthHz: number;
  /** 1 = 4/5 ... 4 = 4/8 */
  codingRate: 1 | 2 | 3 | 4;
  preambleSymbols: number;
}

export const PRESETS = {
  SHORT_FAST: { name: "ShortFast", spreadingFactor: 7, bandwidthHz: 250_000, codingRate: 1, preambleSymbols: 16 },
  MEDIUM_FAST: { name: "MediumFast", spreadingFactor: 9, bandwidthHz: 250_000, codingRate: 1, preambleSymbols: 16 },
  LONG_FAST: { name: "LongFast", spreadingFactor: 11, bandwidthHz: 250_000, codingRate: 1, preambleSymbols: 16 },
  LONG_SLOW: { name: "LongSlow", spreadingFactor: 12, bandwidthHz: 125_000, codingRate: 4, preambleSymbols: 16 },
} satisfies Record<string, LoraPreset>;

export type PresetName = keyof typeof PRESETS;

/** Meshtastic's unencrypted radio header in front of every packet. */
export const MESHTASTIC_HEADER_BYTES = 16;

/**
 * Bytes on air for a Longwave payload: the radio header, then the Data protobuf
 * (portnum tag + 2-byte varint for ports 256-511, payload tag + length varint, payload).
 * 233 payload bytes fill the 255-byte LoRa maximum exactly, which is why Meshtastic caps it there.
 */
export function onAirBytes(payloadBytes: number): number {
  const lengthVarint = payloadBytes < 128 ? 1 : 2;
  return MESHTASTIC_HEADER_BYTES + 3 + 1 + lengthVarint + payloadBytes;
}

/** Time on air in milliseconds for a LoRa PHY payload of `bytes` (explicit header, CRC on). */
export function timeOnAirMs(bytes: number, preset: LoraPreset): number {
  const sf = preset.spreadingFactor;
  const symbolMs = (2 ** sf / preset.bandwidthHz) * 1000;
  const lowDataRate = symbolMs > 16 ? 1 : 0;
  const crc = 1;
  const implicitHeader = 0;
  const numerator = 8 * bytes - 4 * sf + 28 + 16 * crc - 20 * implicitHeader;
  const payloadSymbols = 8 + Math.max(Math.ceil(numerator / (4 * (sf - 2 * lowDataRate))) * (preset.codingRate + 4), 0);
  return (preset.preambleSymbols + 4.25 + payloadSymbols) * symbolMs;
}

export type Region = "EU_868" | "EU_433" | "US" | "ANZ" | "IN";

/** The share of time a node may transmit. Meshtastic enforces 10% in the EU bands. */
export function dutyCycleLimit(region: Region): number {
  return region === "EU_868" || region === "EU_433" ? 0.1 : 1;
}
