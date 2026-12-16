# NAM trainer resources

`loudness_input.wav` is the standardized input NAM's trainer
([neural-amp-modeler](https://github.com/sdatkinson/neural-amp-modeler)
v0.13.0, `nam/models/_resources/loudness_input.wav`; sha256
`84f3c44ddb228909d7ed7bbfeb4c12d0bb761cfd24c2b1925a96071df9392be5`, matching
its wheel's RECORD) feeds a model to compute the `loudness` and `gain`
fields of a `.nam` file's metadata. OpenAxe computes those fields the same way
for captures it trains (`apps/web/src/capture/trainer/namLoudness.ts`), so its
models normalize like any other NAM model.

Redistributed under the MIT license in `LICENSE`, also collected into
`licenses/NeuralAmpModeler-trainer.txt`.
