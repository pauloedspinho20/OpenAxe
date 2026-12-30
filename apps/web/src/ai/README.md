# AI Rig Builder

Turns a description into a preset with a language model that runs in the browser.

1. `catalogPrompt.ts` writes the prompt. A rig with parallel paths has a JSON format of its own (`pathsFormat.ts`), with the blocks inside each path.
2. `webllmBackend.ts` or `builtinAiBackend.ts` asks the model for a small JSON rig, the blueprint (`blueprint.ts`).
3. `designRig.ts` repairs it (`rigChannels.ts`, `rigEffects.ts`), checks it against the request (`requestCheck.ts`) and asks once more if needed.
4. `blueprintToPreset.ts` places the blocks, cables, scenes and channels, and finds captures (`assetResolver.ts`).

A new rig with parallel paths takes a short question first: which gear goes on which path (`pathPlan.ts`). Small models lose track of that while they write a whole rig. The answer is checked against the request, asked for once more if it does not hold up, and then decides where the gear goes (`followPlan.ts`). Without a good answer, the rig stays as the model wrote it.

A plain change to a rig, like "remove the delay" or "make path 2 quieter", is made without the model (`changeRig.ts`). Only a request understood to the last word is: the rest goes to the model, with the current rig in place of the example.

## Benchmark

50 prompts through the real model, each scored against a list of what a good rig for it has:

```bash
pnpm --filter @openaxe/web bench:rigs
```

Run it before and after any change to the prompt, the repairs or the model, and compare the two:

```bash
pnpm --filter @openaxe/web bench:rigs --label=before
pnpm --filter @openaxe/web bench:rigs --label=after --compare=bench-results/before.json
```

- It takes about 10 minutes on an Apple M3. Use `--only=paths,refine` for some of the cases. The `more-paths` and `more-refine` prompts are there to see that a change is not fitted to the first 30.
- `--model=Qwen3-4B-q4f16_1-MLC` tries another WebLLM model. Check its license before offering it to users.
- `--repeat=2` also counts how often the same prompt gives the same rig.
- It needs Google Chrome and a GPU, so CI does not run it. The first run downloads the model to `~/.cache/openaxe/rig-benchmark`.
- Results go to `apps/web/bench-results/`, which Git ignores.

The prompts and what they need are in `benchmark/cases.ts`. They are written by hand and don't use `requestCheck.ts`: the builder must not mark its own work. A case is right only when all of its checks pass.
