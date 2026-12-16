import type { StorybookConfig } from '@storybook/react-vite'
import { mediaVarPlugin } from '../packages/ui/scripts/mediaVarPlugin.mjs'

const config: StorybookConfig = {
  stories: ['../packages/ui/src/**/*.stories.@(js|jsx|mjs|ts|tsx)', '../packages/ui/src/**/*.mdx'],
  addons: ['@storybook/addon-a11y', '@storybook/addon-docs'],
  framework: '@storybook/react-vite',
  viteFinal: async (config) => {
    config.plugins = config.plugins ?? []
    config.plugins.push(mediaVarPlugin())
    return config
  },
}

export default config
