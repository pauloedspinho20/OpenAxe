/**
 * A HardwareButton with a brand mark as its icon. Astro can't hand JSX to a
 * React prop, so pages use this instead of `<HardwareButton icon={…}>`.
 */
import { HardwareButton, type HardwareButtonProps } from '@openaxe/ui'

import type { BrandId } from '../../data/brands'
import { BrandIcon } from './BrandIcon'

export interface BrandButtonProps extends Omit<HardwareButtonProps, 'icon'> {
  brand: BrandId
  iconSize?: number
}

export function BrandButton({ brand, iconSize = 16, ...props }: BrandButtonProps) {
  return <HardwareButton {...props} icon={<BrandIcon id={brand} size={iconSize} />} />
}
