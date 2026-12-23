import {Config} from '@remotion/cli/config';
import path from 'node:path';

Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);

// All projects share one install in ../../engine. A link at projects/node_modules normally makes it
// visible; this also tells the bundler where to look in case the link is missing.
Config.overrideWebpackConfig((config) => ({
  ...config,
  resolve: {
    ...config.resolve,
    modules: [path.resolve(process.cwd(), '..', '..', 'engine', 'node_modules'), ...(config.resolve?.modules ?? ['node_modules'])],
    // Scenes import the shared scene kit as '@kit' (engine/kit, see engine/kit/CONTRACT.md).
    alias: {...(config.resolve?.alias as Record<string, string> | undefined), '@kit': path.resolve(process.cwd(), '..', '..', 'engine', 'kit')},
  },
}));
