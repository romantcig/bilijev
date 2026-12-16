/* eslint-disable @typescript-eslint/no-var-requires */
const { merge } = require('webpack-merge');
const TerserPlugin = require('terser-webpack-plugin');
const common = require('./webpack.common.js');

module.exports = env => {
    let mode = "production";
    env.mode = mode;

    return merge(common(env), {
        mode,
        optimization: {
            minimizer: [
                new TerserPlugin({
                    // Third-party licenses are shipped in public/oss-attribution/attribution.txt,
                    // so don't emit per-bundle *.LICENSE.txt files.
                    extractComments: false,
                    terserOptions: {
                        format: {
                            comments: false,
                        },
                    },
                }),
            ],
        },
    });
};
