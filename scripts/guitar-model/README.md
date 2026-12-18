# OpenAxe Guitar Keypoint Model (Phase 6 — Issue #663)

> **Status: not built yet.** There is no dataset, no trained model and no
> runtime in the app. What exists is the output format below, its decoder
> (`apps/web/src/motion/guitarModel.ts`) and two helper scripts. Nothing in the
> app calls the decoder; the neck is marked by hand.

The plan: a self-hosted, permissively licensed guitar keypoint detector
(`G1`–`G3`) for automatic fretboard calibration and guitar motion features.

## Keypoint Schema (`[1, 11, 3]` — `x, y, confidence` in `[0..1]`)

| Index | Name           | Role                                          |
| ----- | -------------- | --------------------------------------------- |
| 0     | `nutLow`       | Nut edge on lowest-pitch string               |
| 1     | `nutHigh`      | Nut edge on highest-pitch string              |
| 2     | `fret12Low`    | 12th fret edge on lowest-pitch string         |
| 3     | `fret12High`   | 12th fret edge on highest-pitch string        |
| 4     | `fretboardEnd` | Center of the end of the fretboard            |
| 5     | `bridge`       | Bridge saddle center                          |
| 6     | `headstockTip` | Tip of the headstock                          |
| 7–10  | `bodyOutline`  | Upper/lower bout outline points (4 landmarks) |

## Dataset & Licence Policy (PRD §8.4)

- **Never** train shipped weights on non-commercial datasets (e.g. GuiFiR, Guitar Transcription Dataset) or user camera frames.
- Shipped weights may be trained only on:
  1. Synthetic 3D renders with exact equal-temperament fret labels (`synthetic_labels.py`).
  2. Consented volunteer guitar photos accompanied by a signed CC0/Apache-2.0 release.

## Runtime Choice

- Planned runtime: **ONNX Runtime Web** (`onnxruntime-web`, MIT) with WebGPU execution provider and WASM fallback.
- Alternative to benchmark: **LiteRT.js** (`@litertjs/core`, Apache-2.0) — shares the MediaPipe ecosystem if TFLite export matches ONNX WebGPU latency.
- Exported model path: `apps/web/public/mediapipe/models/guitar_keypoints.onnx` (self-hosted, loaded on demand).

## Scripts

- `synthetic_labels.py` — generates synthetic equal-temperament neck keypoint labels for training & validation.
- `export_onnx.py` — exports a trained PyTorch keypoint checkpoint to `guitar_keypoints.onnx` (`opset 17`, `[1, 3, 256, 256]` → `[1, 11, 3]`).
