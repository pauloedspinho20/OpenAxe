/** A model or IR by its id in the asset cache. */
export interface AssetRef {
  id: string
  name: string
}

export interface BlockAsset extends AssetRef {
  /**
   * `waiting`: loads once the preset plays. `missing`: not on this device, or not
   * usable. Kept so that saving the preset does not lose it.
   */
  state: 'loaded' | 'waiting' | 'missing'
}

/** Which model or IR a live block has, in each of its channels if it has them (issue #730). */
export class BlockAssets {
  /** The channel the block is on; 0 for a block without channels. */
  channel = 0
  /** Whether the engine's block has channels, so that a load has to name one. */
  addressed = false
  /** Undefined for a channel never used, which starts as a copy of the current one. */
  private slots: (BlockAsset | null | undefined)[] = []

  get(channel = this.channel): BlockAsset | null {
    const own = this.slots[channel]
    return (own === undefined ? this.slots[this.channel] : own) ?? null
  }

  set(asset: BlockAsset | null, channel = this.channel): void {
    this.slots[channel] = asset
  }

  /** Follow the engine, where a channel was emptied. */
  forget(channel: number): void {
    delete this.slots[channel]
  }

  /** The current channel's, if it is in the engine. */
  loaded(): AssetRef | null {
    const asset = this.get()
    return asset?.state === 'loaded' ? { id: asset.id, name: asset.name } : null
  }

  /** The channel to name in a call to the engine. */
  target(channel = this.channel): number | undefined {
    return this.addressed ? channel : undefined
  }

  /**
   * Follow the engine, where a channel never used became a copy of the current one.
   * True if its model or IR has yet to load.
   */
  startAsCopy(channel: number): boolean {
    if (this.slots[channel] !== undefined) return false
    const asset = this.get(channel)
    this.slots[channel] = asset && { ...asset }
    return asset?.state === 'waiting'
  }

  clone(): BlockAssets {
    const copy = new BlockAssets()
    copy.channel = this.channel
    copy.addressed = this.addressed
    copy.slots = [...this.slots]
    return copy
  }
}
