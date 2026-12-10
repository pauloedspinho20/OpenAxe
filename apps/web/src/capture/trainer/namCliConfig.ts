/**
 * Configs for the desktop "Local Python NAM CLI" backend (`nam-full`), built
 * from the same WaveNet preset and train/validation split the in-app trainers
 * use, so "Lite" means the same network whichever backend trains it.
 *
 * Two model-config formats are sent, because the NAM trainer changed its
 * layer-array schema:
 * - current (checked against v0.13.0): each layer array has a `head` object
 *   `{ out_channels, kernel_size, bias }`; `head_size` / `head_bias` / `gated`
 *   are no longer read, and a config without `head` raises KeyError.
 * - legacy (checked against v0.10.0): `head_size`, `head_bias`, `gated` keyword
 *   arguments; an extra `head` key raises TypeError.
 * The bridge runs the current format first and retries with the legacy one
 * only when the CLI rejects the `head` key.
 */

import type { TrainValSplit } from './dataSplit'
import { computeReceptiveField, type WaveNetConfig } from './wavenetConfig'

/** Per-epoch learning-rate decay, matching the in-app trainers and NAM's defaults. */
const LR_GAMMA = 0.993
/** NAM's default scored samples per training item and items per batch. */
const NAM_NY = 8192
const NAM_BATCH = 16

export type NamCliModelFormat = 'current' | 'legacy'

export interface NamCliTrainArgs {
  modelConfig: Record<string, unknown>
  legacyModelConfig: Record<string, unknown>
  trainStop: number
  /** Scored samples per training item: NAM rejects an `ny` longer than the split. */
  trainNy: number
  /**
   * Items per batch. NAM's loader drops incomplete batches, so a batch larger
   * than the number of items would train on nothing.
   */
  batchSize: number
  valStart: number
  valStop: number
  epochs: number
}

export function buildNamCliModelConfig(
  config: WaveNetConfig,
  learningRate: number,
  format: NamCliModelFormat,
): Record<string, unknown> {
  const layersConfigs = config.layers.map((arr) => {
    const common = {
      input_size: arr.input_size,
      condition_size: arr.condition_size,
      channels: arr.channels,
      kernel_size: arr.kernel_size,
      dilations: [...arr.dilations],
      activation: arr.activation,
    }
    return format === 'current'
      ? { ...common, head: { out_channels: arr.head_size, kernel_size: 1, bias: arr.head_bias } }
      : { ...common, head_size: arr.head_size, gated: arr.gated, head_bias: arr.head_bias }
  })
  return {
    net: {
      name: 'WaveNet',
      config: { layers_configs: layersConfigs, head_scale: config.head_scale },
    },
    optimizer: { lr: learningRate },
    // Scheduler kwargs must be nested: NAM calls `Class(optimizer, **cfg["kwargs"])`.
    lr_scheduler: { class: 'ExponentialLR', kwargs: { gamma: LR_GAMMA } },
  }
}

export function buildNamCliTrainArgs(
  config: WaveNetConfig,
  split: TrainValSplit,
  epochs: number,
  learningRate: number,
): NamCliTrainArgs {
  const warmup = computeReceptiveField(config) - 1
  const trainScored = Math.max(1, split.ranges.trainStop - warmup)
  const trainNy = Math.min(NAM_NY, trainScored)
  const items = Math.max(1, Math.floor(trainScored / trainNy))
  return {
    modelConfig: buildNamCliModelConfig(config, learningRate, 'current'),
    legacyModelConfig: buildNamCliModelConfig(config, learningRate, 'legacy'),
    ...split.ranges,
    trainNy,
    batchSize: Math.min(NAM_BATCH, items),
    epochs,
  }
}
