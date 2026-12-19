/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * This webpack config is used for everything else that the TypeScript transpilation does not do.
 *
 * Some things include:
 *   - Building the Web toolkit (Web extensions must be a single file, hence webpack)
 *   - Building Vue.js files for webviews
 */

const baseConfigFactory = require('../webpack.base.config')
const baseVueConfigFactory = require('../webpack.vue.config')
const baseWebConfigsFactory = require('../webpack.web.config')
const webpack = require('webpack')

module.exports = (env, argv) => {
    const baseVueConfig = baseVueConfigFactory(env, argv)
    const baseConfig = baseConfigFactory(env, argv)

    const config = {
        ...baseConfig,
        entry: {
            'src/stepFunctions/asl/aslServer': './src/stepFunctions/asl/aslServer.ts',
            'src/awsService/sagemaker/detached-server/server': './src/awsService/sagemaker/detached-server/server.ts',
        },
        plugins: [
            ...(baseConfig.plugins ?? []),
            // These entries are standalone child-process bundles that the extension packaging copies
            // as single files (packages/toolkit/scripts/build/copyFiles.ts). Dynamic `import()`s in
            // their dependency graph (e.g. @aws-sdk/credential-providers -> credential-provider-node)
            // would emit numbered chunk files (e.g. `331.js`) next to `dist/`, which are NOT copied
            // into the published extension, so the detached server crashes at runtime with
            // "Cannot find module '../../../../331.js'". Merge async chunks into the entry bundles
            // so each bundle is self-contained. See https://github.com/aws/aws-toolkit-vscode/issues/7915
            new webpack.optimize.LimitChunkCountPlugin({ maxChunks: 1 }),
        ],
    }

    const vueConfig = {
        ...baseVueConfig.config,
        // Inject entry point into all configs.
        entry: {
            ...baseVueConfig.createVueEntries(),
            // The above `createVueEntries` path pattern match does not catch this:
            'src/amazonq/webview/ui/amazonq-ui': './src/amazonq/webview/ui/main.ts',
            'src/amazonq/webview/ui/amazonq-ui-connector-adapter': './src/amazonq/webview/ui/connectorAdapter.ts',
        },
    }

    return [config, vueConfig]
}
