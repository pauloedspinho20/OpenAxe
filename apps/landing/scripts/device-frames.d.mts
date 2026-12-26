/** Types of device-frames.mjs, which plain Node scripts also run. */
export type DeviceId = 'mac' | 'ipad' | 'iphone'

export interface Device {
  viewport: {
    width: number
    height: number
    scale: number
    touch: boolean
    insets: { top?: number; bottom?: number }
  }
  width: number
  height: number
  screen: { x: number; y: number; radius: number }
  body: string
  over: string
}

export interface Placement {
  left: number
  top: number
  width: number
}

export const DEVICES: Record<DeviceId, Device>
export const TRIO: {
  canvas: { width: number; height: number }
  places: Record<DeviceId, Placement>
}
export function frameScreen(
  id: DeviceId,
  screen: string | Buffer,
  width: number,
): Promise<{ png: Buffer; width: number; height: number }>
export function composeScene(
  canvas: { width: number; height: number },
  items: ({ frame: DeviceId; screen: string | Buffer } & Placement)[],
): Promise<Buffer>
